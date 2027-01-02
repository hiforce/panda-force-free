import { memorySessionGuide } from "../../shared/project-memory/session-guide.js";
import { randomUUID } from "node:crypto";
import { memoryResults, projectEvidence } from "./memory-tool.js";
import { evaluatePromptBudget } from "../../shared/harness/context-budget.js";
import { HarnessPromptError } from "../../shared/harness/contracts.js";
import type { MemoryRecall } from "../conversation-history/memory.js";
import type { HarnessConversationOptions, StoredRun } from "./conversation-state.js";
import { runKey } from "./conversation-state.js";
import type { HarnessConversationStore } from "./conversation-store.js";
import { usesSharedCodex, type OpenedHarnessTurn } from "./execution-native.js";
import type { PreparedHarnessPrompt } from "./execution-prompt.js";
import { recallReference, selectHarnessRecall } from "./execution-recall.js";
import type { HarnessVisualEvidence } from "./ports.js";
import type { HarnessPrincipal } from "./registry.js";
import { save } from "./records.js";

type DispatchOptions = Pick<HarnessConversationOptions, "metadata" | "memory" | "sharedCodex">;

/** The native binding, durable dispatch state, and recall receipt move together. */
export async function stageHarnessDispatch(
  options: DispatchOptions,
  records: Pick<HarnessConversationStore, "fenced" | "write"> & Partial<Pick<HarnessConversationStore, "owned">>,
  run: StoredRun,
  { binding, native, sharedCodex, ephemeralHost, info }: OpenedHarnessTurn,
  prompt: PreparedHarnessPrompt,
  principal?: HarnessPrincipal,
) {
  const memory = options.memory;
  const { user, memoryCandidates, previousReferences, budget, userImages } = prompt;
  let promptText = prompt.promptText;
  let visualEvidence: HarnessVisualEvidence[] = [];
  let dispatchReferences = previousReferences;
  let allowLookup = false;
  let memoryMarker: string | undefined;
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
        ...(ephemeralHost ? { ephemeralHost: true as const } : {}),
      };
      conversation.bindings = [
        ...conversation.bindings.filter((item) => item.runtimeId !== run.runtimeId),
        liveBinding,
      ];
    }
    let recalled = false;
    if (memory && acceptsMemory && liveBinding && current.memoryProjectId) {
      const evidence = await selectHarnessRecall(
        memory,
        tx,
        conversation,
        info,
        ephemeralHost ? { ...prompt, previousReferences: [] } : prompt,
      );
      const references = ephemeralHost
        ? [...new Map([...previousReferences, ...evidence.references].map((r) => [r.id, r])).values()]
        : evidence.references;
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
    if (
      acceptsMemory &&
      current.memoryProjectId &&
      current.memoryProjectId === run.memoryProjectId &&
      conversation.projectId === run.memoryProjectId
    ) {
      allowLookup = Boolean(principal && records.owned);
      const marker = allowLookup && native.memoryChannel !== "dynamic" ? "PFMEM_" + randomUUID() + ":" : undefined;
      const memoryGuidance = memorySessionGuide({ kind: "project", lookup: allowLookup, marker });
      if (evaluatePromptBudget(budget, memoryGuidance + promptText, [...userImages, ...visualEvidence]).ok) {
        memoryMarker = marker;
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

  let searches = 0;
  const memoryLookup =
    allowLookup && memory && principal && run.memoryProjectId
      ? async (query: string, view = "search", id?: string) => {
          if (++searches > 6 || !query.trim() || query.length > 320)
            throw new HarnessPromptError("invalidInput", false, 400);
          const scoped = await records.owned!(principal, run.conversationId);
          if (scoped.projectId !== run.memoryProjectId || !(await memory.sources.acceptsTurn(scoped.id, user.seq)))
            throw new HarnessPromptError("conflict", false, 409);
          const prepared = await memory.retrieval.prepareRecall(scoped, query);
          const result = await options.metadata.transaction(async (tx) => {
            const { current, conversation } = await records.fenced(tx, run);
            const live = conversation.bindings.find(
              (b) => b.nativeSessionId === native.id && b.runtimeId === run.runtimeId,
            );
            const previous = live?.memoryReferences ?? [];
            if (
              !live ||
              current.memoryProjectId !== run.memoryProjectId ||
              !current.memoryProjectId ||
              current.memoryProjectId !== conversation.projectId ||
              !(await memory.sources.acceptsTurn(conversation.id, user.seq, tx)) ||
              (previous.length && !(await memory.receipts.bindingIsCurrent(conversation, previous, tx)))
            )
              throw new HarnessPromptError("conflict", false, 409);
            const { found, text } = memoryResults(
              await projectEvidence(
                principal.owner,
                current.memoryProjectId,
                run.id,
                query,
                async () =>
                  current.memoryProjectId === conversation.projectId && conversation.id === run.conversationId,
                () => memory.retrieval.recall(tx, conversation, query, [], prepared),
              ),
              view,
              id,
            );
            const refs = new Map(previous.map((r) => [r.id, r]));
            for (const entry of found) refs.set(entry.id, recallReference(entry));
            if (refs.size > 32) throw new HarnessPromptError("conflict", false, 409);
            if (found.length) {
              live.memoryReferences = [...refs.values()];
              conversation.memorySafeThroughSeq ??= user.seq - 1;
              await memory.receipts.recordRecall(tx, conversation, {
                runId: run.id,
                nativeSessionId: native.id,
                status: "possible",
                references: live.memoryReferences,
              });
              await records.write(tx, conversation);
            }
            return { text, previous: [...refs.values()] };
          });
          dispatchReferences = result.previous;
          return result.text;
        }
      : undefined;
  return {
    promptText,
    visualEvidence,
    dispatchReferences,
    memoryLookup,
    memoryMarker,
    currentReferences: () => dispatchReferences,
  };
}

export function harnessDispatchGuard(
  options: Pick<DispatchOptions, "memory" | "sharedCodex">,
  records: Pick<HarnessConversationStore, "owned">,
  principal: HarnessPrincipal,
  run: StoredRun,
  { conversation, sharedCodex, ephemeralHost }: OpenedHarnessTurn,
  userSeq: number,
  dispatchReferences: readonly MemoryRecall[],
  requireScope = false,
) {
  const memory = options.memory;
  if (!memory || (!requireScope && !dispatchReferences.length && !sharedCodex)) return undefined;
  return async () => {
    const current = await records.owned(principal, conversation.id).catch(() => null);
    if (requireScope && current?.projectId !== run.memoryProjectId)
      throw new HarnessPromptError("conflict", false, 409);
    if (ephemeralHost && (!principal.administrator || !current || current.projectId !== run.memoryProjectId))
      throw new HarnessPromptError("conflict", false, 409);
    if (sharedCodex && !ephemeralHost && (!current || !(await usesSharedCodex(options, current, run.runtimeId))))
      throw new HarnessPromptError("conflict", false, 409);
    if (
      (requireScope || dispatchReferences.length) &&
      (!current ||
        !(await memory.sources
          .acceptsTurn(current.id, userSeq)
          .then(
            (allowed) =>
              allowed && (!dispatchReferences.length || memory.receipts.bindingIsCurrent(current, dispatchReferences)),
          )
          .catch(() => false)))
    )
      throw new HarnessPromptError("conflict", false, 409);
  };
}
