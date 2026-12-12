import type { ContextOccupancyObservation } from "../../shared/harness/context-budget.js";
import type { HarnessRun } from "../../shared/harness/contracts.js";
import type { TokenCount } from "../../shared/engine/types.js";
import { addTokenCounts } from "../../shared/engine/usage.js";
import {
  active,
  key,
  runKey,
  type StoredRun,
  type StoredConversation,
  type HarnessConversationOptions,
} from "./conversation-state.js";
import type { HarnessConversationStore } from "./conversation-store.js";
import { decode, save } from "./records.js";

/** Settle history, permissions, native binding, and memory work within the same record transaction. */
export async function finishHarnessTurn(
  options: Pick<HarnessConversationOptions, "metadata" | "memory">,
  records: Pick<HarnessConversationStore, "write" | "now" | "epoch">,
  run: StoredRun,
  status: "complete" | "cancelled" | "error" | "uncertain",
  error?: HarnessRun["error"],
  {
    expired = false,
    usage,
    context,
    nativeSessionId,
    model,
  }: {
    expired?: boolean;
    usage?: TokenCount;
    context?: ContextOccupancyObservation;
    nativeSessionId?: string;
    model?: string | null;
  } = {},
) {
  await options.metadata.transaction(async (tx) => {
    const current = decode<StoredRun>(await tx.get(runKey(run.id))),
      conversation = decode<StoredConversation>(await tx.get(key(run.conversationId)));
    if (
      !current ||
      !conversation ||
      !active(current) ||
      conversation.activeRunId !== run.id ||
      (expired ? current.leaseUntil >= records.now() : current.epoch !== records.epoch)
    )
      return;
    const nativeHistoryMayHaveChanged = current.status !== "prepared";
    current.status = status;
    if (current.thinking) current.thinking = false;
    current.error = error;
    current.updatedAt = records.now();
    if (usage)
      conversation.tokenUsage = {
        total: addTokenCounts(conversation.tokenUsage?.total, usage),
        updatedAt: current.updatedAt,
      };
    conversation.permissions = [];
    conversation.lastRunId = current.id;
    if (status !== "uncertain") conversation.activeRunId = null;
    const seq = ++conversation.lastSeq;
    if (status === "complete") {
      conversation.lastCompletedRuntime = { runtimeId: run.runtimeId, seq };
      const binding = conversation.bindings.find(
        (value) => value.runtimeId === run.runtimeId && (!nativeSessionId || value.nativeSessionId === nativeSessionId),
      );
      if (binding) {
        binding.synchronizedSeq = seq;
        // Overwrite binding occupancy on every completed turn so stale counts never linger when a later turn reports unknown.
        binding.contextObservation = {
          ...(context ?? { source: "unknown" as const }),
          runtimeId: run.runtimeId,
          nativeSessionId: binding.nativeSessionId,
          model: model !== undefined ? model : (run.model ?? null),
          updatedAt: current.updatedAt,
        };
      }
    }
    // A rejected prepare leaves the previous native history intact.
    else if (status !== "uncertain" && nativeHistoryMayHaveChanged)
      conversation.bindings = conversation.bindings.filter((value) => value.runtimeId !== run.runtimeId);
    await records.write(tx, conversation, [
      {
        type: "status",
        seq,
        messageId: current.assistantMessageId,
        runId: current.id,
        messageRole: "assistant",
        status,
        ...(error ? { error } : {}),
      },
    ]);
    const memory = options.memory;
    if (memory) {
      if (status === "complete" && conversation.memorySafeThroughSeq !== undefined)
        await memory.receipts.confirmRecall(tx, conversation, current.id);
      if (current.memoryOrganization && current.memoryUserSeq !== undefined)
        await memory.organization.queue.enqueue(
          tx,
          current.memoryOrganization,
          conversation.historyBytes,
          current.memoryUserSeq,
        );
    }
    delete current.memoryOrganization;
    delete current.memoryProjectId;
    delete current.memoryUserSeq;
    await save(tx, runKey(current.id), "run", current.owner, current);
  });
  if (run.memoryOrganization) options.memory?.wake();
}
