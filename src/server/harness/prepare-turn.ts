import { validHarnessAttachments, storedHarnessAttachment } from "../../shared/harness/attachments.js";
import { recover } from "../../shared/operation-diagnostics.js";
import { createHash, randomUUID } from "node:crypto";
import { HarnessError, type HarnessHistoryEvent } from "../../shared/harness/contracts.js";
import { visibleHarnessText } from "../../shared/harness/text.js";
import { runKey, validId, type HarnessConversationOptions, type StoredRun } from "./conversation-state.js";
import type { HarnessConversationStore } from "./conversation-store.js";
import { decode, save } from "./records.js";
import type { HarnessPrincipal } from "./registry.js";

export interface HarnessTurnInput {
  requestId: string;
  clientId?: string;
  text: string;
  attachmentIds?: string[];
  model?: string | null;
  effort?: string | null;
}

/** Admit one operation and persist the idempotency receipt and paired messages before execution. */
export async function prepareHarnessTurn(
  options: Pick<HarnessConversationOptions, "metadata" | "registry" | "attachments" | "memory">,
  records: Pick<HarnessConversationStore, "owned" | "write" | "epoch" | "now">,
  principal: HarnessPrincipal,
  id: string,
  input: HarnessTurnInput,
) {
  if (
    !validId(input.requestId) ||
    typeof input.text !== "string" ||
    Buffer.byteLength(input.text) > 256 * 1024 ||
    (!input.text.trim() && !input.attachmentIds?.length)
  )
    throw new HarnessError("invalidInput");
  if (
    input.clientId !== undefined &&
    (typeof input.clientId !== "string" || !/^[a-zA-Z0-9:._-]{1,128}$/.test(input.clientId))
  )
    throw new HarnessError("invalidInput");
  const digest = createHash("sha256")
    .update(
      JSON.stringify({
        text: input.text,
        clientId: input.clientId,
        attachmentIds: input.attachmentIds ?? [],
        model: input.model ?? null,
        effort: input.effort ?? null,
      }),
    )
    .digest("hex");
  const attachmentIds = input.attachmentIds ?? [];
  if (!validHarnessAttachments(attachmentIds)) throw new HarnessError("invalidInput");
  const selected = await records.owned(principal, id);
  const attachments = await options.attachments(principal, attachmentIds, selected);
  const selectedRuntime = await options.registry.require(principal, selected.runtimeId);
  const run = await options.metadata.transaction(async (tx) => {
    const conversation = await records.owned(principal, id, tx),
      receiptId = `receipt:${id}:${input.requestId}`;
    const receipt = decode<{ runId: string; digest: string }>(await tx.get(receiptId));
    if (receipt) {
      if (receipt.digest !== digest) throw new HarnessError("conflict", 409);
      return { value: decode<StoredRun>(await tx.get(runKey(receipt.runId)))!, replay: true };
    }
    if (conversation.activeRunId) throw new HarnessError("busy", 409);
    if (conversation.runtimeId !== selectedRuntime.id) throw new HarnessError("conflict", 409);
    const runtime = selectedRuntime;
    const memory = options.memory;
    const userSeq = conversation.lastSeq + 1;
    const scoped = await memory?.sources.recallScope(conversation).catch(recover("harness/prepare-turn#68", null));
    const activeMemory =
      scoped &&
      memory &&
      (await memory.sources.acceptsTurn(conversation.id, userSeq, tx).catch(recover("harness/prepare-turn#70", false)))
        ? scoped
        : null;
    const memoryOrganization =
      activeMemory && (await memory?.organization.organizationBoundary(tx, activeMemory, userSeq));
    const value: StoredRun = {
      id: randomUUID(),
      conversationId: id,
      owner: principal.owner,
      requestId: input.requestId,
      requestDigest: digest,
      runtimeId: runtime.id,
      model: input.model ?? runtime.defaultModel,
      effort: input.effort ?? (!input.model || input.model === runtime.defaultModel ? runtime.defaultEffort : null),
      permissionMode: conversation.permissionMode ?? "ask",
      status: "prepared",
      epoch: records.epoch,
      leaseUntil: records.now() + 60000,
      ...(memory ? { memoryUserSeq: userSeq } : {}),
      ...(memoryOrganization ? { memoryOrganization } : {}),
      ...(activeMemory ? { memoryProjectId: activeMemory.projectId } : {}),
      userMessageId: randomUUID(),
      assistantMessageId: randomUUID(),
      createdAt: records.now(),
      updatedAt: records.now(),
    };
    const metadata = attachments.map(storedHarnessAttachment);
    const messages: HarnessHistoryEvent[] = (["user", "assistant"] as const).map((role) => {
      const seq = ++conversation.lastSeq;
      return {
        type: "message",
        seq,
        message: {
          id: role === "user" ? value.userMessageId : value.assistantMessageId,
          seq,
          runId: value.id,
          role,
          ...(role === "user" && input.clientId ? { clientId: input.clientId } : {}),
          runtimeId: runtime.id,
          model: value.model,
          text: role === "user" ? input.text : "",
          attachments: role === "user" ? metadata : [],
          status: role === "user" ? "complete" : "running",
          createdAt: records.now(),
        },
      };
    });
    conversation.activeRunId = value.id;
    conversation.selection = { model: value.model, effort: value.effort };
    if (!conversation.title) conversation.title = visibleHarnessText(input.text).split("\n")[0]!.slice(0, 100);
    await records.write(tx, conversation, messages);
    await save(tx, runKey(value.id), "run", principal.owner, value);
    await save(tx, receiptId, "receipt", principal.owner, { runId: value.id, digest });
    return { value, replay: false };
  });

  return { run, attachments };
}
