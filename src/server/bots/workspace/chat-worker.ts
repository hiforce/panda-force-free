import { randomUUID } from "node:crypto";
import { isRecord } from "../../../shared/records.js";
import type { ApplicationToolEngine } from "../../../shared/engine/application-tools.js";
import type { BotConfig } from "../../../shared/bots/contracts.js";
import type { BotChatMessage } from "../../../shared/bots/workspace.js";
import type { BotRepository } from "../repository.js";
import { executeBotChat } from "./chat-execution.js";
import { recoverBotChat } from "./chat-lease.js";
import {
  chatPrefix,
  chatReceiptPrefix,
  messageWrite,
  unchangedWrite,
  type BotChatCleanup,
  type BotChatState,
} from "./chat-records.js";
import type { BotWorkspaceRecord } from "./storage.js";
import type { BotChatContextPort } from "./chat-context.js";

function cleanupCheck(
  row: BotWorkspaceRecord<BotChatCleanup>,
  version: number,
  extra: { state?: string; dueBefore?: number } = {},
) {
  return {
    kind: row.kind,
    id: row.id,
    version,
    ...(row.data.type === "engine"
      ? row.data.cleanupId
        ? { cleanupId: row.data.cleanupId }
        : { cleanupId: null, runtimeId: row.data.runtimeId ?? "codex" }
      : {}),
    ...extra,
  };
}

/** Durable chat claims and cleanup records survive process restarts; local aborts are an additional fast path. */
export class BotChatWorker {
  private timer: ReturnType<typeof setInterval> | null = null;
  private stopped = false;
  private ticking: Promise<void> | null = null;
  private active = new Map<string, { controller: AbortController; promise: Promise<void> }>();
  private cleaning = new Map<string, Promise<void>>();
  constructor(
    private store: BotRepository,
    private engine: (bot: BotConfig) => ApplicationToolEngine,
    private directory: (botId: string) => string,
    private context?: BotChatContextPort,
    private now: () => number = Date.now,
  ) {}
  start() {
    if (this.timer) return;
    this.timer = setInterval(() => void this.tick(), 1000);
    this.timer.unref();
    void this.tick();
  }
  interrupt(owner: string, botId: string) {
    this.active.get(JSON.stringify([owner, botId]))?.controller.abort();
  }
  tick() {
    if (this.stopped) return Promise.resolve();
    if (this.ticking) return this.ticking;
    const work = this.drain()
      .catch(() => {})
      .finally(() => {
        if (this.ticking === work) this.ticking = null;
      });
    this.ticking = work;
    return work;
  }
  private async drain() {
    for (const expired of await this.store.workspace.scan<BotChatState>("chat", {
      state: "running",
      dueBefore: Date.now(),
      limit: 20,
    }))
      await recoverBotChat(this.store.workspace, expired);
    const queued = await this.store.workspace.scan<BotChatState>("chat", {
      state: "queued",
      dueBefore: Date.now(),
      limit: 20,
    });
    for (const row of queued) {
      if (this.stopped || this.active.size >= 2) break;
      const key = JSON.stringify([row.owner, row.botId]);
      if (this.active.has(key) || !row.data.pending) continue;
      const state: BotChatState = { ...row.data, pending: { ...row.data.pending, lease: randomUUID() } },
        dueAt = Date.now() + 30000,
        message = await this.store.workspace.get<BotChatMessage>(row.owner, {
          kind: "chat-message",
          id: state.pending!.assistantId,
        });
      if (!message) continue;
      if (
        !(await this.store.workspace.batch(row.owner, {
          checks: [
            { kind: row.kind, id: row.id, version: row.version },
            { kind: message.kind, id: message.id, version: message.version },
          ],
          puts: [
            unchangedWrite(row, state, { state: "running", dueAt }),
            messageWrite(row.botId, { ...message.data, status: "running" }),
          ],
        }))
      )
        continue;
      const controller = new AbortController(),
        promise = executeBotChat(
          this.store,
          { ...row, version: row.version + 1, state: "running", dueAt, data: state },
          controller,
          this.engine,
          this.directory,
          this.context,
        )
          .catch(() => {})
          .finally(() => {
            this.active.delete(key);
            void this.tick();
          });
      this.active.set(key, { controller, promise });
    }
    const scanNow = this.now();
    for (const row of await this.store.workspace.scan<BotChatCleanup>("cleanup", {
      dueBefore: scanNow,
      limit: 20,
    })) {
      if (this.stopped || this.cleaning.size >= 2) break;
      const key = JSON.stringify([row.owner, row.id]);
      if (this.cleaning.has(key) || row.state === "blocked") continue;
      const state =
        row.data.type === "engine"
          ? { ...row.data, cleanupId: row.data.cleanupId || randomUUID(), lease: randomUUID() }
          : { ...row.data, lease: randomUUID() };
      const dueAt = this.now() + 30000;
      if (
        !(await this.store.workspace.batch(row.owner, {
          checks: [cleanupCheck(row, row.version, { state: row.state, dueBefore: scanNow })],
          puts: [unchangedWrite(row, state, { state: "running", dueAt })],
        }))
      )
        continue;
      const promise = this.cleanup({ ...row, version: row.version + 1, state: "running", dueAt, data: state })
        .catch(() => {})
        .finally(() => {
          this.cleaning.delete(key);
          void this.tick();
        });
      this.cleaning.set(key, promise);
    }
  }
  private startCleanupRenewal(row: BotWorkspaceRecord<BotChatCleanup>) {
    let version = row.version;
    let active = true;
    let pending: Promise<void> = Promise.resolve();
    const timer = setInterval(() => {
      if (!active || this.stopped) return;
      pending = pending.then(async () => {
        if (!active || this.stopped) return;
        const ok = await this.store.workspace
          .batch(row.owner, {
            checks: [cleanupCheck(row, version)],
            puts: [unchangedWrite(row, row.data, { state: "running", dueAt: this.now() + 30000 })],
          })
          .catch(() => false);
        if (ok) version += 1;
        else active = false;
      });
    }, 10000);
    timer.unref();
    return {
      version: () => version,
      async stop() {
        active = false;
        clearInterval(timer);
        await pending;
      },
    };
  }
  private async finishEngineSettlement(
    state: { row: BotWorkspaceRecord<Extract<BotChatCleanup, { type: "engine" }>>; version: number },
    engine: ApplicationToolEngine,
  ) {
    if (state.row.data.phase !== "settling") {
      const settlingData = { ...state.row.data, phase: "settling" as const };
      const marked = await this.store.workspace.batch(state.row.owner, {
        checks: [cleanupCheck(state.row, state.version)],
        puts: [unchangedWrite(state.row, settlingData, { state: "running", dueAt: this.now() + 30000 })],
      });
      if (marked) {
        state.row = { ...state.row, data: settlingData };
        state.version += 1;
      } else {
        // Only adopt a newer version if another worker genuinely bumped the row for the same cleanupId.
        const latest = await this.store.workspace.get<BotChatCleanup>(state.row.owner, {
          kind: state.row.kind,
          id: state.row.id,
        });
        if (
          !latest ||
          latest.version === state.version ||
          latest.data.type !== "engine" ||
          latest.data.cleanupId !== state.row.data.cleanupId
        ) {
          throw new Error("Cleanup queue confirmation conflicted");
        }
        const latestSettling = { ...latest.data, phase: "settling" as const };
        const markedLatest = await this.store.workspace.batch(latest.owner, {
          checks: [cleanupCheck(latest, latest.version)],
          puts: [unchangedWrite(latest, latestSettling, { state: "running", dueAt: this.now() + 30000 })],
        });
        if (!markedLatest) throw new Error("Cleanup queue confirmation conflicted");
        state.row = { ...latest, data: latestSettling } as BotWorkspaceRecord<
          Extract<BotChatCleanup, { type: "engine" }>
        >;
        state.version = latest.version + 1;
      }
    }
    if (state.row.data.cleanupId) {
      await engine.acknowledgeForget?.(state.row.data.sessionId, state.row.data.cleanupId);
    }
    const removed = await this.store.workspace.batch(state.row.owner, {
      checks: [cleanupCheck(state.row, state.version)],
      removes: [{ kind: state.row.kind, id: state.row.id }],
    });
    if (!removed) throw new Error("Cleanup queue confirmation conflicted");
  }
  private async cleanup(row: BotWorkspaceRecord<BotChatCleanup>) {
    let activeRow: BotWorkspaceRecord<BotChatCleanup> = row;
    let currentVersion = row.version;
    const renewal = row.data.type === "engine" ? this.startCleanupRenewal(row) : null;
    try {
      if (row.data.type === "records") {
        const messages = await this.store.workspace.list(row.owner, "chat-message", {
            botId: row.botId,
            prefix: row.botId + ":",
            before: chatPrefix(row.botId, row.data.throughGeneration + 1),
            limit: 80,
          }),
          receipts = await this.store.workspace.list(row.owner, "chat-receipt", {
            botId: row.botId,
            prefix: row.botId + ":send:",
            before: chatReceiptPrefix(row.botId, row.data.throughGeneration + 1),
            limit: 80,
          }),
          rows = [...messages, ...receipts];
        await this.store.workspace.batch(row.owner, {
          checks: [
            { kind: row.kind, id: row.id, version: row.version },
            ...rows.map((r) => ({ kind: r.kind, id: r.id, version: r.version })),
          ],
          removes: rows.length ? rows.map((r) => ({ kind: r.kind, id: r.id })) : [{ kind: row.kind, id: row.id }],
          ...(rows.length ? { puts: [unchangedWrite(row, row.data, { state: "pending", dueAt: this.now() })] } : {}),
        });
        return;
      }
      const bot = await this.store.bot(row.owner, row.botId),
        engine = this.engine({ ...bot, model: row.data.model, runtimeId: row.data.runtimeId ?? "codex" });
      let alreadyConfirmed = row.data.phase === "settling";
      if (!alreadyConfirmed && row.data.cleanupId && engine.inspectForgetReceipt) {
        const receiptStatus = await engine.inspectForgetReceipt(
          row.data.sessionId,
          row.data.cleanupId,
          row.data.bindingId,
        );
        alreadyConfirmed = receiptStatus === "confirmed" || receiptStatus === "settled";
      }
      if (!alreadyConfirmed) {
        if (!engine.forget) {
          await renewal?.stop();
          currentVersion = renewal?.version() ?? currentVersion;
          await this.store.workspace.batch(row.owner, {
            checks: [cleanupCheck(row, currentVersion)],
            puts: [
              unchangedWrite(
                row,
                { ...row.data, failure: "providerDeletionUnavailable" as const },
                { state: "blocked", dueAt: null },
              ),
            ],
          });
          return;
        }
        if (bot.sessionId === row.data.sessionId)
          throw new Error("Task session cannot be deleted by human chat cleanup");
        await engine.forget(row.data.sessionId, {
          cleanupId: row.data.cleanupId,
          bindingId: row.data.bindingId ?? null,
          allowLegacyBackfill: !row.data.runtimeId || row.data.runtimeId === "codex",
          lease: row.data.lease,
          leaseUntil: row.dueAt ?? this.now() + 30000,
        });
      }
      await renewal?.stop();
      currentVersion = renewal?.version() ?? currentVersion;
      const settlement = {
        row: row as BotWorkspaceRecord<Extract<BotChatCleanup, { type: "engine" }>>,
        version: currentVersion,
      };
      try {
        await this.finishEngineSettlement(settlement, engine);
      } finally {
        activeRow = settlement.row;
        currentVersion = settlement.version;
      }
    } catch (error) {
      await renewal?.stop();
      if (activeRow === row) currentVersion = renewal?.version() ?? currentVersion;
      await this.recordCleanupFailure(activeRow, currentVersion, error);
    } finally {
      await renewal?.stop();
    }
  }
  private async recordCleanupFailure(row: BotWorkspaceRecord<BotChatCleanup>, version: number, error: unknown) {
    if (isRecord(error) && (error.code === "capabilityUnavailable" || error.cleanupOwnershipUnverified === true)) {
      await this.store.workspace.batch(row.owner, {
        checks: [cleanupCheck(row, version)],
        puts: [
          unchangedWrite(
            row,
            {
              ...row.data,
              failure: error.code === "capabilityUnavailable" ? "providerDeletionUnavailable" : "cleanupUnavailable",
            },
            { state: "blocked", dueAt: null },
          ),
        ],
      });
      return;
    }
    if (isRecord(error) && (error.cleanupWaiting === "in_flight" || error.cleanupWaiting === "uncertain")) {
      const waitAttempts = (row.data.waitAttempts ?? 0) + 1;
      await this.store.workspace.batch(row.owner, {
        checks: [cleanupCheck(row, version)],
        puts: [
          unchangedWrite(
            row,
            { ...row.data, waitAttempts, failure: "cleanupUnavailable" as const },
            {
              state: "pending",
              dueAt: this.now() + Math.min(300000, 1000 * 2 ** Math.min(waitAttempts, 8)),
            },
          ),
        ],
      });
      return;
    }
    const attempts = (row.data.attempts ?? 0) + 1;
    await this.store.workspace.batch(row.owner, {
      checks: [cleanupCheck(row, version)],
      puts: [
        unchangedWrite(
          row,
          { ...row.data, attempts, failure: "cleanupUnavailable" as const },
          {
            state: attempts >= 8 ? "blocked" : "pending",
            dueAt: attempts >= 8 ? null : this.now() + Math.min(300000, 1000 * 2 ** attempts),
          },
        ),
      ],
    });
  }
  async retryCleanup(owner: string, botId: string) {
    await this.store.bot(owner, botId);
    for (const row of await this.store.workspace.list<BotChatCleanup>(owner, "cleanup", {
      botId,
      state: "blocked",
      limit: 1000,
    }))
      await this.store.workspace.batch(owner, {
        checks: [cleanupCheck(row, row.version, { state: "blocked" })],
        puts: [unchangedWrite(row, { ...row.data, attempts: 0 }, { state: "pending", dueAt: this.now() })],
      });
    await this.tick();
  }
  async close() {
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
    for (const work of this.active.values()) work.controller.abort();
    await this.ticking;
    await Promise.allSettled([...this.active.values()].map((work) => work.promise).concat([...this.cleaning.values()]));
  }
}
