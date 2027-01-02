import type { EngineEnvelope } from "../../shared/engine/contracts.js";
import { errorCode, errorStatus } from "../../shared/errors.js";
import { HarnessError, type HarnessHistoryEvent } from "../../shared/harness/contracts.js";
import { isRecord } from "../../shared/records.js";
import type { ConversationHistory } from "../conversation-history/ports.js";
import type { RecordStore, RecordTransaction } from "../storage-records/contracts.js";
import { decode, save } from "./storage/values.js";
import {
  nativeMemoryIdentity,
  nativeMemoryKind,
  nativeMemoryKey,
  nativeMemorySourceId,
  type MemoryConversation,
} from "./records.js";
import { visibleNativeMemoryText } from "./rules.js";
import type { ProjectMemory } from "./service.js";
type JournalMemory = {
  sources: Pick<ProjectMemory["sources"], "authorize" | "scope" | "source">;
  policies: Pick<ProjectMemory["policies"], "policy">;
  organization: Pick<ProjectMemory["organization"], "contributions" | "organizationBoundary" | "queue" | "backfills">;
  sourceChanges: Pick<ProjectMemory["sourceChanges"], "configureSource">;
  wake(): void;
};
import type { ScopedConversation } from "./source-access.js";

type Item = { id: string; role: "user" | "assistant"; text: string };
type NativeSource = MemoryConversation & {
  nativeId: string;
  enabledAt: number;
  pending?: { turnId: string; startedAt: number; items: Item[] };
  lastAuthorizationDenied?: { observedAt: number; stage: "stage" | "commit"; clearedPending: boolean };
};
type Destination = { owner: string; projectId: string; id: string; cwd: string };

export type NativeMemoryJournalEvent =
  | {
      kind: "authorizationDenied";
      sourceId: string;
      owner: string;
      projectId: string;
      stage: "stage" | "commit";
      clearedPending: boolean;
      observedAt: number;
    }
  | {
      kind: "recordFailed";
      sourceId: string;
      stage: "observe";
      code: string;
      retryable: boolean;
      observedAt: number;
    };

const nativeIdPattern = /^[a-zA-Z0-9-]{1,128}$/u;
const itemIdPattern = /^[a-zA-Z0-9_.:-]{1,180}$/u;
const auditThrottleMs = 60_000;
const maxAuditEntries = 256;

const authorizationDenied = (error: unknown) =>
  [403, 404].includes(errorStatus(error)) || ["forbidden", "notFound"].includes(errorCode(error));

function recordDiagnostic(
  recent: Map<string, number>,
  event: NativeMemoryJournalEvent,
  report?: (event: NativeMemoryJournalEvent) => void,
) {
  const bucket =
    event.kind === "authorizationDenied"
      ? `${event.kind}:${event.sourceId}:${event.stage}:${event.clearedPending}`
      : `${event.kind}:${event.sourceId}:${event.code}`;
  const previous = recent.get(bucket);
  if (previous !== undefined && event.observedAt - previous < auditThrottleMs) return;
  if (recent.size >= maxAuditEntries) recent.clear();
  recent.set(bucket, event.observedAt);
  if (report) report(event);
  else console.warn("[project-memory:native-journal]", JSON.stringify(event));
}

function item(value: unknown): Item | undefined {
  if (!isRecord(value) || typeof value.id !== "string" || !itemIdPattern.test(value.id)) return;
  const role = value.type === "userMessage" ? "user" : value.type === "agentMessage" ? "assistant" : undefined;
  if (!role || (role === "assistant" && value.phase != null && value.phase !== "final_answer")) return;
  const text =
    role === "assistant" && typeof value.text === "string"
      ? value.text
      : role === "user" && Array.isArray(value.content)
        ? value.content
            .filter((part) => isRecord(part) && part.type === "text" && typeof part.text === "string")
            .map((part) => part.text)
            .join("\n")
        : "";
  // Match the organizer's bounded text input. Do not stage tool output or attachment bodies.
  if (text.length > 65_536) return;
  const cleaned = visibleNativeMemoryText(text);
  if (!cleaned) return;
  return { id: value.id, role, text: cleaned };
}

async function appendTurnHistory(
  tx: RecordTransaction,
  history: ConversationHistory,
  source: NativeSource,
  runId: string,
  startedAt: number,
  user: readonly Item[],
  assistant: Item | undefined,
) {
  const events: HarnessHistoryEvent[] = [];
  // One evidence anchor for each user item, including a steering message in the same completed turn.
  for (const [index, part] of user.entries()) {
    const currentRun = index === 0 ? runId : nativeMemoryIdentity(runId, part.id);
    const messageId = nativeMemoryIdentity(currentRun, part.id);
    const assistantId = nativeMemoryIdentity(currentRun, "assistant");
    const seq = ++source.lastSeq;
    events.push({
      type: "message",
      seq,
      message: {
        id: messageId,
        seq,
        runId: currentRun,
        role: "user",
        runtimeId: "codex",
        model: null,
        text: part.text,
        status: "complete",
        attachments: [],
        createdAt: startedAt,
      },
    });
    if (assistant) events.push({ type: "text", seq: ++source.lastSeq, messageId: assistantId, text: assistant.text });
    await save(tx, "run:" + currentRun, "memory-native-turn", source.owner, {
      owner: source.owner,
      conversationId: source.id,
      userMessageId: messageId,
      assistantMessageId: assistantId,
      status: "complete",
    });
  }
  source.historyBytes = await history.append(source.owner, source.id, source.historyBytes, events);
}

type InitialHistory = { days: 7 | 30; turns: { id: string; startedAt: number; items: unknown[] }[] };
async function stageCompletedTurns(
  tx: RecordTransaction,
  history: ConversationHistory,
  source: NativeSource,
  backfill: InitialHistory,
) {
  const id = source.id;
  for (const turn of backfill.turns) {
    if (
      !itemIdPattern.test(turn.id) ||
      !Number.isSafeInteger(turn.startedAt) ||
      turn.startedAt < source.enabledAt - backfill.days * 86400000 ||
      turn.startedAt > source.enabledAt
    )
      continue;
    const run = nativeMemoryIdentity("native-memory-turn", id, turn.id);
    if (await tx.get("run:" + run)) continue;
    const parts = turn.items.map(item).filter((part) => part !== undefined);
    const user = parts.filter((p) => p.role === "user");
    if (user.length)
      await appendTurnHistory(
        tx,
        history,
        source,
        run,
        turn.startedAt,
        user,
        parts.findLast((p) => p.role === "assistant"),
      );
  }
}

export class NativeMemoryJournal {
  private readonly inflight = new Map<string, Promise<void>>();
  private readonly recentAudits = new Map<string, number>();
  private closed = false;

  constructor(
    private readonly metadata: RecordStore,
    private readonly history: ConversationHistory,
    private readonly memory: JournalMemory,
    private readonly now: () => number = Date.now,
    private readonly report?: (event: NativeMemoryJournalEvent) => void,
  ) {}

  private source(destination: Destination, stored: NativeSource | null) {
    if (stored && (stored.owner !== destination.owner || stored.projectId !== destination.projectId))
      throw new HarnessError("notFound", 404);
    return stored;
  }

  private async contributionAllowed(scope: ScopedConversation): Promise<boolean> {
    try {
      await this.memory.sources.authorize(scope, "contribute");
      return true;
    } catch (error) {
      if (authorizationDenied(error)) return false;
      throw error;
    }
  }

  async view(destination: Destination) {
    const id = nativeMemorySourceId(destination.id);
    const source = this.source(destination, decode<NativeSource>(await this.metadata.read(nativeMemoryKey(id))));
    const [policy, config, contributions] = await Promise.all([
      this.memory.policies.policy(destination.owner, destination.projectId),
      this.memory.sources.source(id),
      source ? this.memory.organization.contributions(source) : undefined,
    ]);
    return {
      revision: config.revision,
      enabled: !!source && config.write === true,
      paused: config.pausedAfterSeq !== undefined,
      task: source
        ? (
            await this.memory.organization.backfills.view({
              owner: destination.owner,
              id,
              projectId: destination.projectId,
            })
          ).task
        : null,
      organizerEnabled: policy.model.enabled,
      contributed: contributions?.entries.length ?? 0,
    };
  }

  async configure(destination: Destination, revision: number, enabled: boolean, backfill?: InitialHistory) {
    const id = nativeMemorySourceId(destination.id),
      key = nativeMemoryKey(id);
    await this.metadata.transaction(async (tx) => {
      const previous = this.source(destination, decode<NativeSource>(await tx.get(key)));
      const config = await this.memory.sources.source(id, tx);
      if (config.revision !== revision) throw new HarnessError("conflict", 409);
      const source: NativeSource = previous ?? {
        id,
        owner: destination.owner,
        projectId: destination.projectId,
        nativeId: destination.id,
        cwd: destination.cwd,
        historyBytes: 0,
        lastSeq: 0,
        archivedAt: null,
        revision: 0,
        enabledAt: this.now(),
      };
      if (backfill && (previous || !enabled || revision !== 0 || config.generation !== 0))
        throw new HarnessError("conflict", 409);
      if (enabled) await this.memory.sources.authorize(source, "contribute");
      if (previous && (config.pausedAfterSeq === undefined) === enabled) return;
      if (!previous && !enabled) return;
      await this.memory.sourceChanges.configureSource(tx, source, {
        revision,
        write: true,
        paused: !enabled,
        revoke: false,
      });
      delete source.pending;
      if (enabled) source.enabledAt = this.now();
      if (backfill) {
        const policy = await this.memory.policies.policy(destination.owner, destination.projectId, tx);
        if (!policy.model.enabled || !policy.model.selection) throw new HarnessError("conflict", 409);
        await stageCompletedTurns(tx, this.history, source, backfill);
      }
      await save(tx, key, nativeMemoryKind, source.owner, source);
      if (backfill)
        await this.memory.organization.backfills.start(
          { owner: source.owner, id, projectId: destination.projectId },
          { days: backfill.days, requestId: crypto.randomUUID() },
          tx,
        );
    });
    return this.view(destination);
  }

  observe(message: EngineEnvelope) {
    const { method, params } = message;
    const id = params?.threadId;
    if (this.closed || typeof id !== "string" || !nativeIdPattern.test(id) || !params) return;
    if (method !== "turn/started" && method !== "turn/completed" && method !== "item/completed") return;
    const rawTurn: unknown = params.turn;
    const turn = isRecord(rawTurn) ? rawTurn : undefined;
    const turnId = method === "item/completed" ? params.turnId : turn?.id;
    if (typeof turnId !== "string" || !itemIdPattern.test(turnId)) return;
    const observedAt = this.now();
    const completed = method === "turn/completed";
    const started = method === "turn/started";
    const raw =
      method === "item/completed" ? [params.item] : Array.isArray(turn?.items) ? turn.items.slice(0, 128) : [];
    const items = raw.flatMap((value) => {
      const valid = item(value);
      return valid ? [valid] : [];
    });
    if (method === "item/completed" && !items.length) return;
    const status = turn?.status;
    const work = (this.inflight.get(id) ?? Promise.resolve())
      .then(() => this.record(id, turnId, items, observedAt, started, completed ? status === "completed" : null))
      .catch((error: unknown) => {
        const code = errorCode(error) ?? (error instanceof Error ? error.name : "unknown");
        recordDiagnostic(
          this.recentAudits,
          {
            kind: "recordFailed",
            sourceId: nativeMemorySourceId(id),
            stage: "observe",
            code,
            retryable: !authorizationDenied(error),
            observedAt,
          },
          this.report,
        );
      })
      .finally(() => {
        if (this.inflight.get(id) === work) this.inflight.delete(id);
      });
    this.inflight.set(id, work);
  }

  private async record(
    nativeId: string,
    turnId: string,
    items: Item[],
    observedAt: number,
    started: boolean,
    terminal: boolean | null,
  ) {
    const id = nativeMemorySourceId(nativeId);
    const key = nativeMemoryKey(id);
    const stage = terminal === null ? "stage" : "commit";
    const existing = decode<NativeSource>(await this.metadata.read(key));
    if (!existing) return;
    const existingConfig = await this.memory.sources.source(id);
    const active =
      existingConfig.write === true && existingConfig.pausedAfterSeq === undefined && observedAt > existing.enabledAt;
    if (!active && !existing.pending) return;
    const preScope = active ? await this.memory.sources.scope(existing) : null;
    const preInScope = !!preScope && preScope.projectId === existing.projectId;
    if ((!preInScope || !(await this.contributionAllowed(preScope))) && !existing.pending) {
      if (preScope && preInScope) {
        recordDiagnostic(
          this.recentAudits,
          {
            kind: "authorizationDenied",
            sourceId: id,
            owner: existing.owner,
            projectId: preScope.projectId,
            stage,
            clearedPending: false,
            observedAt,
          },
          this.report,
        );
      }
      return;
    }
    let auditEvent: NativeMemoryJournalEvent | undefined;
    const queued = await this.metadata.transaction(async (tx) => {
      const source = decode<NativeSource>(await tx.get(key));
      const config = await this.memory.sources.source(id, tx);
      if (!source) return false;
      const clearPending = async (denied = false) => {
        if (!source.pending) return false;
        delete source.pending;
        if (denied) source.lastAuthorizationDenied = { observedAt, stage, clearedPending: true };
        await save(tx, key, nativeMemoryKind, source.owner, source);
        return true;
      };
      if (config.write !== true || config.pausedAfterSeq !== undefined) {
        await clearPending();
        return false;
      }
      if (observedAt <= source.enabledAt) return false;
      const scope = await this.memory.sources.scope(source);
      if (!scope || scope.projectId !== source.projectId) {
        await clearPending();
        return false;
      }
      if (!(await this.contributionAllowed(scope))) {
        const clearedPending = await clearPending(true);
        auditEvent = {
          kind: "authorizationDenied",
          sourceId: id,
          owner: source.owner,
          projectId: scope.projectId,
          stage,
          clearedPending,
          observedAt,
        };
        return false;
      }
      const runId = nativeMemoryIdentity("native-memory-turn", id, turnId);
      if (await tx.get("run:" + runId)) return false;
      const pending = source.pending;
      if (!started && pending?.turnId !== turnId) return false;
      const captured = new Map(pending?.turnId === turnId ? pending.items.map((part) => [part.id, part]) : []);
      for (const part of items) {
        if (captured.has(part.id) || captured.size < 16) captured.set(part.id, part);
      }
      if (terminal === null) {
        source.pending = {
          turnId,
          startedAt: pending?.turnId === turnId ? pending.startedAt : observedAt,
          items: [...captured.values()],
        };
        await save(tx, key, nativeMemoryKind, source.owner, source);
        return false;
      }
      delete source.pending;
      const user = [...captured.values()].filter(({ role }) => role === "user");
      const assistant = [...captured.values()].filter(({ role }) => role === "assistant").at(-1);
      const boundary =
        terminal && user.length
          ? await this.memory.organization.organizationBoundary(tx, scope, source.lastSeq + 1)
          : null;
      if (!boundary) {
        await save(tx, key, nativeMemoryKind, source.owner, source);
        return false;
      }
      await appendTurnHistory(tx, this.history, source, runId, pending!.startedAt, user, assistant);
      await save(tx, key, nativeMemoryKind, source.owner, source);
      await this.memory.organization.queue.enqueue(tx, boundary, source.historyBytes, source.lastSeq);
      return true;
    });
    if (auditEvent) recordDiagnostic(this.recentAudits, auditEvent, this.report);
    if (queued) this.memory.wake();
  }

  async close() {
    this.closed = true;
    await Promise.all(this.inflight.values());
  }
}
