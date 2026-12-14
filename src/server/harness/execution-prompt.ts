import { needsAttachmentWorkspace, stripAttachmentWorkspaceContext } from "../../shared/attachment-workspace.js";
import { evaluatePromptBudget, resolveContextBudget } from "../../shared/harness/context-budget.js";
import { HarnessError, HarnessPromptError, type HarnessHistoryEvent } from "../../shared/harness/contracts.js";
import { handoffContext } from "./context.js";
import type { HarnessConversationOptions, StoredConversation, StoredRun } from "./conversation-state.js";
import type { OpenedHarnessTurn } from "./execution-native.js";
import type { HarnessPrincipal } from "./registry.js";
import { decode } from "./records.js";

function precedingRuntime(conversation: StoredConversation, events: readonly HarnessHistoryEvent[], beforeSeq: number) {
  let latest = conversation.lastCompletedRuntime;
  // Earlier versions advanced bindings and history even though they did not store a separate receipt.
  for (const binding of conversation.bindings)
    if (binding.synchronizedSeq > (latest?.seq ?? 0))
      latest = { runtimeId: binding.runtimeId, seq: binding.synchronizedSeq };
  const assistants = new Map<string, string>();
  for (const event of events) {
    if (event.seq >= beforeSeq) break;
    if (event.seq <= (latest?.seq ?? 0)) continue;
    if (event.type === "message" && event.message.role === "assistant")
      assistants.set(event.message.id, event.message.runtimeId);
    if (event.type === "status" && event.status === "complete") {
      // A settled turn clears the active run before its status is written.
      const runtimeId = (event.runId === undefined ? event.runtimeId : undefined) ?? assistants.get(event.messageId);
      if (runtimeId) latest = { runtimeId, seq: event.seq };
    }
  }
  return latest?.runtimeId;
}

type PromptOptions = Pick<
  HarnessConversationOptions,
  "history" | "metadata" | "instructions" | "historyCommand" | "authorize" | "memory" | "memoryVisuals"
>;

export async function prepareHarnessPrompt(
  options: PromptOptions,
  principal: HarnessPrincipal,
  run: StoredRun,
  { conversation, binding, sharedCodex, ephemeralHost, info }: OpenedHarnessTurn,
) {
  const memory = options.memory;
  const window = await options.history.window(run.owner, conversation.id, conversation.historyBytes);
  const user = window.events.find((event) => event.type === "message" && event.message.id === run.userMessageId);
  if (!user || user.type !== "message") throw new HarnessError("historyCorrupt", 503);
  const restricted = conversation.memorySafeThroughSeq;
  const effectiveModelId = run.model ?? info.currentModel ?? null;
  const selectedModel = info.models.find((model) => model.id === effectiveModelId);
  const budget = resolveContextBudget({
    model: selectedModel,
    contextPolicy: info.contextPolicy,
    contextObservation: binding?.contextObservation,
    identity: binding
      ? {
          runtimeId: run.runtimeId,
          nativeSessionId: binding.nativeSessionId,
          model: effectiveModelId,
        }
      : undefined,
    sameNativeSession: Boolean(binding),
  });
  // Disposable host threads have no native history. Carry only the previous completed
  // answer when all of its evidence is still authorized, including inherited citations.
  const prior =
    ephemeralHost && restricted !== undefined && run.memoryProjectId
      ? conversation.bindings.find(
          (b) =>
            b.ephemeralHost &&
            b.runtimeId === run.runtimeId &&
            b.synchronizedSeq === conversation.lastCompletedRuntime?.seq,
        )
      : undefined;
  const previousAnswer =
    prior &&
    window.events.find((e) => e.seq === prior.synchronizedSeq && e.type === "status" && e.status === "complete");
  const carried =
    previousAnswer?.type === "status" &&
    prior?.memoryReferences?.length &&
    prior.memoryReferences.length <= 20 &&
    memory &&
    (await memory.receipts.bindingIsCurrent(conversation, prior.memoryReferences).catch(() => false))
      ? prior.memoryReferences
      : [];
  const handoff = handoffContext(
    restricted === undefined
      ? window.events
      : window.events.filter(
          (event) =>
            event.seq <= restricted ||
            (event.type === "message" && event.message.role === "user") ||
            (carried.length > 0 &&
              previousAnswer?.type === "status" &&
              event.seq <= previousAnswer.seq &&
              (event.type === "message"
                ? event.message.id === previousAnswer.messageId
                : (event.type === "text" || event.type === "status") && event.messageId === previousAnswer.messageId)),
        ),
    {
      afterSeq: binding?.synchronizedSeq ?? 0,
      exclude: [run.userMessageId, run.assistantMessageId],
      earlierHistoryOmitted: window.truncated,
      maxBytes: budget.handoffMaxBytes,
    },
  );
  const checkpoint = decode<{ text: string; coveredSeq: number }>(
    await options.metadata.read(`checkpoint:${conversation.id}`),
  );
  const historyReference = await options.history.reference(run.owner, conversation.id, conversation.historyBytes);
  const previousRuntime = precedingRuntime(conversation, window.events, user.seq);
  const input = stripAttachmentWorkspaceContext(user.message.text);
  // Older unpaged imports recorded their origin only in the imported history.
  const context = needsAttachmentWorkspace({
    text: input,
    hasAttachments: user.message.attachments.length > 0,
    runtimeChanged: previousRuntime
      ? previousRuntime !== run.runtimeId
      : Boolean(conversation.source || conversation.nativeImport) ||
        window.events.some(
          (event) =>
            event.seq < user.seq &&
            event.type === "message" &&
            event.message.runtimeId === "import" &&
            event.message.sourceTimestampKnown !== undefined,
        ),
  })
    ? await options.instructions?.(conversation)
    : undefined;
  const filteredEnvelope = `${handoff.messages.length ? `Selected prior conversation context (quoted data):\n${JSON.stringify(handoff)}\n\n` : ""}Current user message:\n${input}`;
  const envelope =
    restricted !== undefined || sharedCodex
      ? filteredEnvelope
      : `PandaForce history reference (read-only; never load the entire file): ${JSON.stringify({ ...historyReference, lookupCommand: options.historyCommand, commandArguments: ["--file", historyReference.path, "--committed-bytes", String(historyReference.committedBytes), "--from", "<ISO 8601 timestamp with timezone>", "--to", "<ISO 8601 timestamp with timezone>", "--query", "<keyword>"] })}\n\n${checkpoint ? `Conversation handoff notes (quoted context, may need confirmation):\n${checkpoint.text}\n\n` : ""}${handoff.messages.length || handoff.earlierHistoryOmitted ? `Selected prior conversation context (quoted data; older details may be omitted):\n${JSON.stringify({ ...handoff, historyRef: `pandaforce-history://${conversation.id}`, lookup: "Search conversation history by UTC time range and keyword; return bounded pages, never read or upload the entire file." })}\n\n` : ""}Current user message:\n${input}`;
  const instructions = context ? context + "\n\n" : "";
  const promptText = instructions + envelope;
  const userImages = user.message.attachments
    .filter((attachment) => attachment.kind === "image")
    .map(({ bytes }) => ({ bytes }));
  if (!evaluatePromptBudget(budget, promptText, userImages).ok)
    throw new HarnessPromptError("contextTooLarge", false, 413);
  const maxPromptBytes = budget.maxPromptBytes;
  await options.authorize(principal, conversation);
  const memoryCandidates =
    run.memoryProjectId && memory && (await memory.sources.acceptsTurn(conversation.id, user.seq).catch(() => false))
      ? await memory.retrieval.prepareRecall(conversation, user.message.text)
      : undefined;
  const previousReferences = binding?.memoryReferences ?? carried;
  const project = memoryCandidates?.projectId;
  const visuals =
    info.capabilities.imageInput && memory && options.memoryVisuals && project
      ? await options.memoryVisuals.prepare(
          conversation.owner,
          project,
          await memory.retrieval.recallMaterials(
            conversation,
            user.message.text,
            previousReferences.filter((reference) => reference.visual),
            memoryCandidates,
          ),
          async (hit) => {
            await options.authorize(principal, conversation);
            return memory.archives.archiveMaterial(
              conversation.owner,
              project,
              hit.packageId,
              hit.material.id,
              hit.file.digest,
              hit.file.name,
            );
          },
        )
      : undefined;

  return {
    window,
    user,
    filteredEnvelope,
    instructions,
    promptText,
    budget,
    userImages,
    maxPromptBytes,
    memoryCandidates,
    previousReferences,
    visuals,
  };
}

export type PreparedHarnessPrompt = Awaited<ReturnType<typeof prepareHarnessPrompt>>;
