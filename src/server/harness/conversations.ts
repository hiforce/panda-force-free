import { readHarnessSnapshot, type HarnessSnapshotPage } from "./conversation-read.js";
export { projectHarnessHistory } from "./conversation-read.js";
import { createHarnessConversation, type HarnessConversationInput } from "./conversation-create.js";
import { prepareHarnessTurn, type HarnessTurnInput } from "./prepare-turn.js";
import { finishHarnessTurn } from "./turn-completion.js";
import { cancelHarnessTurn, respondHarnessPermission, steerHarnessTurn } from "./permission-steering.js";
import { runKey, type Execution, type HarnessConversationOptions } from "./conversation-state.js";
import { HarnessConversationStore } from "./conversation-store.js";
import { HarnessTurnStream } from "./stream-flusher.js";
import { runHarnessTurn } from "./execution-runner.js";
export type { HarnessConversationOptions } from "./conversation-state.js";
import { harnessSummary } from "../../shared/harness/presentation.js";
import type { HarnessHistoryQuery } from "../../shared/harness/contracts.js";
import { createHash, randomUUID } from "node:crypto";
import { HarnessError, type HarnessRun } from "../../shared/harness/contracts.js";
import type { HarnessMetadataTransaction, HarnessSourcePage } from "./ports.js";
import type { HarnessPrincipal } from "./registry.js";
import { decode } from "./records.js";
import type { HarnessSteeringInput } from "./turn-steering.js";
import type { MemoryConversation } from "../conversation-history/memory.js";
import type { ProjectSessionBinding } from "../conversation-history/session-membership.js";

/** The application owns conversation identity, durable visible history, dispatch receipts and native-session bindings. */
export class HarnessConversations {
  private readonly executing = new Map<string, Execution>();
  private stopped = false;
  private readonly records: HarnessConversationStore;
  private readonly stream: HarnessTurnStream;
  constructor(private readonly options: HarnessConversationOptions) {
    this.records = new HarnessConversationStore(options, randomUUID(), options.now ?? Date.now);
    this.stream = new HarnessTurnStream(options.metadata, this.records);
  }
  async memoryAuthority(
    principal: HarnessPrincipal,
    id: string,
    transaction?: HarnessMetadataTransaction,
    includeDeleted?: boolean,
  ): Promise<MemoryConversation> {
    const {
      id: recordId,
      owner,
      projectId,
      revision,
      cwd,
      archivedAt,
      historyBytes,
      lastSeq,
      title,
      activeRunId,
      memoryPrivate,
    } = await this.records.owned(principal, id, transaction, includeDeleted);
    return {
      id: recordId,
      owner,
      projectId,
      revision,
      cwd,
      archivedAt,
      historyBytes,
      lastSeq,
      title,
      activeRunId,
      memoryPrivate,
    };
  }
  async create(principal: HarnessPrincipal, input: HarnessConversationInput) {
    const { id, projectId, replay } = await createHarnessConversation(this.options, this.records, principal, input);
    if (!replay && projectId && this.options.bindProject) {
      try {
        await this.withAssignmentCheckpoints(principal, [id], async ([session]) =>
          this.options.bindProject!(projectId, session!),
        );
      } catch (error) {
        await this.delete(principal, id).catch(() => {});
        throw error;
      }
    }
    return this.snapshot(principal, id);
  }
  async importNative(
    principal: HarnessPrincipal,
    threadId: string,
    runtimeId: string,
    imported: HarnessSourcePage & { projectId?: string },
    confirmedId?: string,
  ) {
    const fingerprint = createHash("sha256")
      .update(
        JSON.stringify([
          1,
          threadId,
          runtimeId,
          imported.cwd,
          imported.projectId ?? null,
          imported.title,
          imported.cursor,
          imported.history,
        ]),
      )
      .digest("hex");
    if (confirmedId) {
      await this.options.registry.require(principal, runtimeId);
      const known = await this.records.owned(principal, confirmedId).catch((error: unknown) => {
        if (error instanceof HarnessError && error.code === "notFound") return null;
        throw error;
      });
      if (known?.nativeImportFingerprint === fingerprint) {
        const cwd = await this.options.workspace(principal, {
          projectId: imported.projectId ?? null,
          cwd: imported.cwd,
          preserveSourceDirectory: true,
        });
        const result = await this.snapshot(principal, confirmedId);
        if (
          !result.run &&
          result.conversation.runtimeId === runtimeId &&
          result.conversation.cwd === cwd &&
          result.conversation.projectId === (imported.projectId ?? null)
        )
          return result;
      }
    }
    return this.create(principal, {
      ...imported,
      runtimeId,
      nativeImport: true,
      nativeImportFingerprint: fingerprint,
      ...(imported.cursor ? { source: { threadId, cursor: imported.cursor } } : {}),
    });
  }
  list(principal: HarnessPrincipal) {
    return this.records.list(principal);
  }
  detachProject<T>(
    principal: HarnessPrincipal,
    id: string,
    project: string,
    detach: (tx: HarnessMetadataTransaction) => Promise<T>,
  ) {
    return this.records.detachProject(principal, id, project, detach);
  }
  async summary(principal: HarnessPrincipal, id: string) {
    return harnessSummary((await this.records.summaries([await this.records.owned(principal, id)]))[0]!);
  }
  withAssignmentCheckpoints<T>(
    principal: HarnessPrincipal,
    ids: readonly string[],
    commit: (sessions: readonly ProjectSessionBinding[]) => Promise<T>,
  ) {
    return this.records.withAssignmentCheckpoints(principal, ids, commit);
  }
  snapshot(principal: HarnessPrincipal, id: string, page: HarnessSnapshotPage = {}) {
    return readHarnessSnapshot(this.options, this.records, principal, id, page, {
      executionFor: (conversationId) => this.executing.get(conversationId),
      stopped: () => this.stopped,
    });
  }
  async switch(principal: HarnessPrincipal, id: string, runtimeId: string, revision: number) {
    await this.records.switch(principal, id, runtimeId, revision);
    return this.snapshot(principal, id);
  }
  async configurePermission(principal: HarnessPrincipal, id: string, mode: unknown, revision: number) {
    await this.records.configurePermission(principal, id, mode, revision);
    return this.snapshot(principal, id);
  }
  delete(principal: HarnessPrincipal, id: string, impactToken?: string) {
    return this.records.delete(principal, id, impactToken);
  }
  rename(principal: HarnessPrincipal, id: string, title: string) {
    return this.records.rename(principal, id, title);
  }
  async submit(principal: HarnessPrincipal, id: string, input: HarnessTurnInput) {
    if (this.stopped) throw new HarnessError("unavailable", 503);
    const { run, attachments } = await prepareHarnessTurn(this.options, this.records, principal, id, input);
    if (!run.replay) {
      const execution: Execution = {
        run: run.value,
        work: null,
        agent: null,
        native: null,
        pending: "",
        flush: Promise.resolve(),
        timer: null,
        heartbeat: null,
        cancelled: false,
        thinking: false,
        permissions: new Map(),
        tools: new Map(),
      };
      this.executing.set(id, execution);
      execution.work = runHarnessTurn(
        this.options,
        this.records,
        this.stream,
        {
          stopped: () => this.stopped,
          finish: (run, status, error, result) =>
            finishHarnessTurn(this.options, this.records, run, status, error, result),
          release: ({ run }) => {
            if (this.executing.get(run.conversationId) === execution) this.executing.delete(run.conversationId);
          },
        },
        principal,
        execution,
        attachments,
      ).catch(() => {});
    }
    return { runId: run.value.id, replay: run.replay };
  }
  steer(principal: HarnessPrincipal, id: string, input: HarnessSteeringInput) {
    return steerHarnessTurn(
      {
        ...this.turnControls(),
        attachments: (...args) => this.options.attachments(...args),
        instructions: this.options.instructions,
        stopped: () => this.stopped,
      },
      principal,
      id,
      input,
    );
  }
  async history(principal: HarnessPrincipal, id: string, input: HarnessHistoryQuery) {
    const conversation = await this.records.owned(principal, id);
    return this.options.history.queryTime(principal.owner, id, conversation.historyBytes, input);
  }
  checkpoint(principal: HarnessPrincipal, id: string, text: string) {
    return this.records.checkpoint(principal, id, text);
  }
  cancel(principal: HarnessPrincipal, id: string, expectedTurnId?: string) {
    return cancelHarnessTurn(this.turnControls(), principal, id, expectedTurnId);
  }
  async resolveUncertain(principal: HarnessPrincipal, id: string) {
    await this.options.metadata.transaction(async (tx) => {
      const conversation = await this.records.owned(principal, id, tx);
      if (!conversation.activeRunId) return;
      const run = decode<HarnessRun>(await tx.get(runKey(conversation.activeRunId)));
      if (run?.status !== "uncertain") throw new HarnessError("busy", 409);
      if (this.executing.has(id)) throw new HarnessError("busy", 409);
      conversation.bindings = conversation.bindings.filter((binding) => binding.runtimeId !== run.runtimeId);
      conversation.activeRunId = null;
      await this.records.write(tx, conversation);
    });
  }
  permission(principal: HarnessPrincipal, id: string, publicId: string, optionId: string | null) {
    return respondHarnessPermission(this.turnControls(), principal, id, publicId, optionId);
  }
  private turnControls() {
    return {
      metadata: this.options.metadata,
      records: this.records,
      executionFor: (conversationId: string) => this.executing.get(conversationId),
    };
  }
  async close() {
    this.stopped = true;
    await Promise.allSettled(
      [...this.executing.values()].map(async (execution) => {
        execution.cancelled = true;
        await execution.agent?.close();
        await execution.steering?.catch(() => {});
        await finishHarnessTurn(this.options, this.records, execution.run, "uncertain", "deliveryUncertain");
        await execution.work;
      }),
    );
  }
}
