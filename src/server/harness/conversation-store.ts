import { supportsPermission } from "../../shared/harness/capabilities.js";
import { reportFailure } from "../../shared/operation-diagnostics.js";
import { harnessSummary } from "../../shared/harness/presentation.js";
import type { ProjectSessionBinding } from "../conversation-history/session-membership.js";
import {
  HarnessError,
  isHarnessPermissionMode,
  type HarnessHistoryEvent,
  type HarnessRun,
  type HarnessPermissionMode,
} from "../../shared/harness/contracts.js";
import type { HarnessMetadataTransaction } from "./ports.js";
import type { HarnessPrincipal } from "./registry.js";
import { decode, save } from "./records.js";
import {
  active,
  key,
  runKey,
  validId,
  type HarnessConversationOptions,
  type StoredConversation,
  type StoredRun,
} from "./conversation-state.js";

type StoreOptions = Pick<HarnessConversationOptions, "metadata" | "history" | "authorize" | "registry" | "memory">;

export function conversationView(value: StoredConversation) {
  const {
    owner: _owner,
    historyBytes: _bytes,
    bindings: _bindings,
    permissions: _permissions,
    lastRunId: _last,
    lastCompletedRuntime: _lastCompletedRuntime,
    source: _source,
    nativeImport: _nativeImport,
    nativeImportFingerprint: _nativeImportFingerprint,
    creationRequest: _creationRequest,
    memorySafeThroughSeq: _memorySafeThroughSeq,
    tokenUsage: _usage,
    ...view
  } = value;
  return view;
}
/** Owns record authorization, run fencing, and the committed history offset. */
export class HarnessConversationStore {
  constructor(
    private readonly options: StoreOptions,
    readonly epoch: string,
    readonly now: () => number,
  ) {}
  async owned(principal: HarnessPrincipal, id: string, tx?: HarnessMetadataTransaction, includeDeleted = false) {
    if (!validId(id)) throw new HarnessError("notFound", 404);
    const conversation = decode<StoredConversation>(await (tx ? tx.get(key(id)) : this.options.metadata.read(key(id))));
    if (!conversation || conversation.owner !== principal.owner || (!includeDeleted && conversation.archivedAt != null))
      throw new HarnessError("notFound", 404);
    await this.options.authorize(principal, conversation);
    return conversation;
  }
  async fenced(tx: HarnessMetadataTransaction, run: HarnessRun) {
    const current = decode<StoredRun>(await tx.get(runKey(run.id))),
      conversation = decode<StoredConversation>(await tx.get(key(run.conversationId)));
    if (
      !current ||
      !conversation ||
      current.epoch !== this.epoch ||
      !active(current) ||
      current.leaseUntil < this.now() ||
      conversation.activeRunId !== run.id
    )
      throw new HarnessError("leaseLost", 409);
    return { current, conversation };
  }
  async write(tx: HarnessMetadataTransaction, conversation: StoredConversation, events: HarnessHistoryEvent[] = []) {
    if (events.length)
      conversation.historyBytes = await this.options.history.append(
        conversation.owner,
        conversation.id,
        conversation.historyBytes,
        events.map((event) => ({
          ...event,
          runtimeId: event.type === "message" ? event.message.runtimeId : conversation.runtimeId,
          runId:
            event.runId ?? (event.type === "message" ? event.message.runId : (conversation.activeRunId ?? undefined)),
        })),
      );
    conversation.revision++;
    conversation.updatedAt = this.now();
    await save(tx, key(conversation.id), "conversation", conversation.owner, conversation);
  }
  async permissionMode(principal: HarnessPrincipal, runtimeId: string, value: unknown): Promise<HarnessPermissionMode> {
    if (!isHarnessPermissionMode(value)) throw new HarnessError("invalidInput");
    const runtime = await this.options.registry.require(principal, runtimeId);
    if (!supportsPermission(this.options.registry.view(runtime).capabilities, value))
      throw new HarnessError("capabilityUnavailable", 409);
    return value;
  }
  async summaries(visible: StoredConversation[]) {
    // Older conversations only have a run reference. Resolve authorized rows in bounded batches.
    const metadata = this.options.metadata;
    const missing = visible.filter((c) => !c.selection && (c.activeRunId || c.lastRunId));
    for (let i = 0; i < missing.length; i += 256) {
      const batch = missing.slice(i, i + 256);
      const owner = batch[0]!.owner;
      const keys = batch.map((c) => runKey((c.activeRunId || c.lastRunId)!));
      const rows = metadata.readMany
        ? await metadata.readMany("run", owner, keys)
        : await Promise.all(keys.map((k) => metadata.read(k)));
      const runs = new Map(rows.map((row) => [row?.id, row]));
      for (const conversation of batch) {
        const id = conversation.activeRunId || conversation.lastRunId!;
        const row = runs.get(runKey(id));
        if (!row || row.kind !== "run" || row.owner !== conversation.owner) continue;
        const run = decode<HarnessRun>(row);
        if (
          run?.id === id &&
          run.owner === conversation.owner &&
          run.conversationId === conversation.id &&
          run.runtimeId === conversation.runtimeId
        )
          conversation.selection = { model: run.model, effort: run.effort };
      }
    }
    return visible.map(conversationView);
  }
  async list(principal: HarnessPrincipal) {
    const values = (await this.options.metadata.list("conversation", principal.owner)).map((row) =>
      decode<StoredConversation>(row)!,
    );
    const result: StoredConversation[] = [];
    const projects = new Map<string, Promise<void>>();
    for (const value of values) {
      if (value.archivedAt != null || value.owner !== principal.owner) continue;
      try {
        await this.options.authorize(principal, value, projects);
        result.push(value);
      } catch (error) {
        if (error instanceof HarnessError && [403, 404].includes(error.status)) continue;
        reportFailure("conversation.authorize", error);
        throw error;
      }
    }
    return this.summaries(result);
  }
  async detachProject<T>(
    principal: HarnessPrincipal,
    id: string,
    project: string,
    detach: (tx: HarnessMetadataTransaction) => Promise<T>,
  ) {
    return this.options.metadata.transaction(async (tx) => {
      const conversation = await this.owned(principal, id, tx);
      if (conversation.projectId !== null && conversation.projectId !== project)
        throw new HarnessError("notFound", 404);
      if (
        conversation.activeRunId ||
        conversation.memorySafeThroughSeq !== undefined ||
        conversation.bindings.some(({ memoryReferences }) => memoryReferences?.length)
      )
        throw new HarnessError("conflict", 409);
      const result = await detach(tx);
      if (conversation.projectId !== null) {
        conversation.projectId = null;
        await this.write(tx, conversation);
      }
      return result;
    });
  }
  withAssignmentCheckpoints<T>(
    principal: HarnessPrincipal,
    ids: readonly string[],
    commit: (sessions: readonly ProjectSessionBinding[]) => Promise<T>,
  ) {
    return this.options.metadata.transaction(async (tx) => {
      const sessions: ProjectSessionBinding[] = [];
      for (const id of ids) {
        const conversation = await this.owned(principal, id, tx);
        sessions.push({
          ...harnessSummary(conversation),
          updatedAt: conversation.updatedAt / 1000,
          checkpoint: { throughBytes: conversation.historyBytes, throughSeq: conversation.lastSeq },
        });
      }
      // Keep a concurrent submit or archive from crossing the same committed boundary.
      return commit(sessions);
    });
  }
  async switch(principal: HarnessPrincipal, id: string, runtimeId: string, revision: number) {
    await this.options.registry.require(principal, runtimeId);
    await this.options.metadata.transaction(async (tx) => {
      const conversation = await this.owned(principal, id, tx);
      if (conversation.activeRunId) throw new HarnessError("busy", 409);
      if (conversation.revision !== revision) throw new HarnessError("conflict", 409);
      if (conversation.runtimeId !== runtimeId) delete conversation.selection;
      conversation.runtimeId = runtimeId;
      conversation.permissionMode = "ask";
      await this.write(tx, conversation);
    });
  }
  async configurePermission(principal: HarnessPrincipal, id: string, mode: unknown, revision: number) {
    const selected = await this.owned(principal, id);
    const permissionMode = await this.permissionMode(principal, selected.runtimeId, mode);
    await this.options.metadata.transaction(async (tx) => {
      const conversation = await this.owned(principal, id, tx);
      if (conversation.activeRunId) throw new HarnessError("busy", 409);
      if (conversation.revision !== revision || conversation.runtimeId !== selected.runtimeId)
        throw new HarnessError("conflict", 409);
      conversation.permissionMode = permissionMode;
      await this.write(tx, conversation);
    });
  }
  /** A durable tombstone fences every read/send and late callback without touching project or native source files. */
  async delete(principal: HarnessPrincipal, id: string, impactToken?: string) {
    await this.options.metadata.transaction(async (tx) => {
      const value = await this.owned(principal, id, tx, true);
      if (value.archivedAt != null) return;
      const run = value.activeRunId ? decode<HarnessRun>(await tx.get(runKey(value.activeRunId))) : null;
      if (run && active(run)) throw new HarnessError("busy", 409);
      await this.options.memory?.sourceChanges.assertRemovalImpact(tx, value, impactToken);
      await this.options.memory?.sources.retainSourceOnDelete(tx, value);
      value.archivedAt = this.now();
      value.activeRunId = null;
      value.permissions = [];
      await this.write(tx, value);
    });
    this.options.memory?.wake();
  }
  async rename(principal: HarnessPrincipal, id: string, title: string) {
    if (!title.trim() || title.length > 160) throw new HarnessError("invalidInput");
    await this.options.metadata.transaction(async (tx) => {
      const value = await this.owned(principal, id, tx);
      value.title = title.trim();
      await this.write(tx, value);
    });
  }
  async checkpoint(principal: HarnessPrincipal, id: string, text: string) {
    if (typeof text !== "string" || Buffer.byteLength(text) > 16000) throw new HarnessError("invalidInput");
    await this.options.metadata.transaction(async (tx) => {
      const conversation = await this.owned(principal, id, tx);
      if (conversation.activeRunId) throw new HarnessError("busy", 409);
      const previous = await tx.get(`checkpoint:${id}`);
      const value = {
        text,
        coveredSeq: conversation.lastSeq,
        source: "user",
        updatedAt: this.now(),
      };
      await save(
        tx,
        `checkpoint-version:${id}:${(previous?.revision ?? 0) + 1}`,
        "checkpoint-version",
        principal.owner,
        value,
      );
      await save(tx, `checkpoint:${id}`, "checkpoint", principal.owner, value);
    });
  }
}
