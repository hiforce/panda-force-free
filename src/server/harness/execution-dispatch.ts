import { evaluatePromptBudget } from "../../shared/harness/context-budget.js";
import { HarnessPromptError } from "../../shared/harness/contracts.js";
import type { MemoryRecall } from "../conversation-history/memory.js";
import type { HarnessConversationOptions, StoredRun } from "./conversation-state.js";
import { runKey } from "./conversation-state.js";
import type { HarnessConversationStore } from "./conversation-store.js";
import { usesSharedCodex, type OpenedHarnessTurn } from "./execution-native.js";
import type { PreparedHarnessPrompt } from "./execution-prompt.js";
import { selectHarnessRecall } from "./execution-recall.js";
import type { HarnessVisualEvidence } from "./ports.js";
import type { HarnessPrincipal } from "./registry.js";
import { save } from "./records.js";

type DispatchOptions = Pick<HarnessConversationOptions, "metadata" | "memory" | "sharedCodex">;

/** The native binding, durable dispatch state, and recall receipt move together. */
export async function stageHarnessDispatch(
  options: DispatchOptions,
  records: Pick<HarnessConversationStore, "fenced" | "write">,
  run: StoredRun,
  { binding, native, sharedCodex, info }: OpenedHarnessTurn,
  prompt: PreparedHarnessPrompt,
) {
  const memory = options.memory;
  const { user, memoryCandidates, previousReferences, budget, userImages } = prompt;
  let promptText = prompt.promptText;
  let visualEvidence: HarnessVisualEvidence[] = [];
  let dispatchReferences = previousReferences;
  await options.metadata.transaction(async (tx) => {
    const { current, conversation } = await records.fenced(tx, run);
    const acceptsMemory =
      memory &&
      (previousReferences.length || current.memoryProjectId) &&
      (await memory.sources.acceptsTurn(conversation.id, user.seq, tx).catch(() => false));
    if (
      memory &&
      previousReferences.length &&
      (!acceptsMemory || !(await memory.receipts.bindingIsCurrent(conversation, previousReferences, tx)))
    )
      throw new HarnessPromptError("conflict", false, 409);
    let liveBinding = conversation.bindings.find(
      (item) => item.runtimeId === run.runtimeId && item.nativeSessionId === native.id,
    );
    if (!binding) {
      liveBinding = {
        runtimeId: run.runtimeId,
        nativeSessionId: native.id,
        scopeId: conversation.id,
        synchronizedSeq: 0,
        configurationRevision: 0,
        ...(sharedCodex ? { sharedCodex: true as const } : {}),
      };
      conversation.bindings = [
        ...conversation.bindings.filter((item) => item.runtimeId !== run.runtimeId),
        liveBinding,
      ];
    }
    let recalled = false;
    if (memory && !sharedCodex && acceptsMemory && liveBinding && current.memoryProjectId) {
      const evidence = await selectHarnessRecall(memory, tx, conversation, info, prompt);
      const { references } = evidence;
      if (references.length) {
        await memory.receipts.recordRecall(tx, conversation, {
          runId: run.id,
          nativeSessionId: native.id,
          status: "possible",
          references,
        });
        const replaced = new Set(references.map(({ id }) => id));
        liveBinding.memoryReferences = [
          ...previousReferences.filter((reference) => !replaced.has(reference.id)),
          ...references,
        ];
        dispatchReferences = liveBinding.memoryReferences;
        // Resuming a stale binding or replaying raw replies could reintroduce withdrawn evidence.
        conversation.memorySafeThroughSeq ??= user.seq - 1;
        promptText = evidence.promptText;
        visualEvidence = evidence.visualEvidence;
        recalled = true;
      }
    }
    if (acceptsMemory && current.memoryProjectId) {
      const memoryGuidance =
        "Use relevant user-provided conversation context and authorized project memory as evidence before deciding whether to search the web. " +
        "For a question about the user's earlier experiences or preferences, avoid guessing a personal fact from public results. " +
        "If the relevant detail is missing, say so or ask for a clue. Use the web when asked or when useful for public details, " +
        "and distinguish those findings from what the user previously shared. Keep private details out of web queries.\n\n";
      if (evaluatePromptBudget(budget, memoryGuidance + promptText, [...userImages, ...visualEvidence]).ok) {
        promptText = memoryGuidance + promptText;
      }
    }
    if (memory && !recalled && memoryCandidates?.available === false)
      await memory.receipts.recordRecall(tx, conversation, {
        runId: run.id,
        nativeSessionId: native.id,
        status: "indexUnavailable",
        references: [],
      });
    current.status = "dispatching";
    await save(tx, runKey(run.id), "run", run.owner, current);
    await records.write(tx, conversation);
  });

  return { promptText, visualEvidence, dispatchReferences };
}

export function harnessDispatchGuard(
  options: Pick<DispatchOptions, "memory" | "sharedCodex">,
  records: Pick<HarnessConversationStore, "owned">,
  principal: HarnessPrincipal,
  run: StoredRun,
  { conversation, sharedCodex }: OpenedHarnessTurn,
  userSeq: number,
  dispatchReferences: readonly MemoryRecall[],
) {
  const memory = options.memory;
  if (!memory || (!dispatchReferences.length && !sharedCodex)) return undefined;
  return async () => {
    const current = await records.owned(principal, conversation.id).catch(() => null);
    if (sharedCodex && (!current || !(await usesSharedCodex(options, current, run.runtimeId))))
      throw new HarnessPromptError("conflict", false, 409);
    if (
      dispatchReferences.length &&
      (!current ||
        !(await memory.sources
          .acceptsTurn(current.id, userSeq)
          .then((allowed) => allowed && memory.receipts.bindingIsCurrent(current, dispatchReferences))
          .catch(() => false)))
    )
      throw new HarnessPromptError("conflict", false, 409);
  };
}
