import type { DataView } from "../../shared/data-view.js";
import type {
  Conversation,
  ConversationHistory,
  EngineItem,
  EngineTurn,
  SessionSummary,
} from "../../shared/engine/types.js";
import { readAsyncQuestions, retireAnsweredAsyncQuestions } from "../../shared/engine/async-questions.js";

type Thread = DataView<SessionSummary>;
type History = DataView<ConversationHistory>;
type Turn = DataView<EngineTurn>;
type Item = DataView<EngineItem>;

function containsOlderPage(previous: Thread | null | undefined, history: History) {
  const oldest = previous?.history?.oldestItemId;
  if (history.resetLoadedHistory || history.mode !== "snapshot" || !oldest || !history.oldestItemId) return false;
  if (oldest === history.oldestItemId) return false;
  const count = (turns?: readonly Turn[]) =>
    (turns || []).reduce((total, turn) => total + (turn.items || []).length, 0);
  const updated = count(history.turns);
  return Number(history.totalItems) > updated && count(previous?.turns) > updated;
}

function applyHistoryUpdates(turns: Map<string, Turn>, updated: readonly Turn[]) {
  for (const turn of updated) {
    const old = turns.get(turn.id);
    const items = new Map((old?.items || []).map((item) => [item.id, item]));
    for (const item of turn.items || []) {
      const retired = items.get(item.id)?.questionState === "earlier" && readAsyncQuestions(item);
      items.set(item.id, retired ? { ...item, questionState: "earlier" } : item);
    }
    if (items.size || (turn.id && typeof turn.status === "string"))
      turns.set(turn.id, {
        ...old,
        ...turn,
        items: [...items.values()].sort((a, b) => (a.historyOrder ?? Infinity) - (b.historyOrder ?? Infinity)),
      });
  }
}

function placeJournalQuestions(items: Item[], questions: readonly Item[]) {
  for (const question of questions) {
    const sequence = question.questionUserSequence;
    if (typeof sequence !== "number" || !Number.isSafeInteger(sequence) || sequence < 1) continue;
    const index = items.findIndex((entry) => entry.id === question.id);
    // Native pagination supplies an authoritative order. A bounded journal
    // user sequence cannot be used as an offset within a partial history page.
    if (index < 0 || Number.isFinite(items[index]?.historyOrder)) continue;
    const [entry] = items.splice(index, 1);
    let userSequence = 0;
    const nextUser = items.findIndex((candidate) => candidate.type === "userMessage" && ++userSequence > sequence);
    items.splice(nextUser < 0 ? items.length : nextUser, 0, entry);
  }
}

// Supplement only loaded turns so bounded history pages retain their boundaries.
function addQuestionSupplements(turns: Map<string, Turn>, supplements: readonly Turn[]) {
  for (const supplement of supplements) {
    const turn = turns.get(supplement.id);
    if (!turn) continue;
    const items = new Map(turn.items.map((item) => [item.id, item]));
    const questions = supplement.items || [];
    for (const item of questions) {
      const alias = item.questionSourceId ? items.get(item.questionSourceId) : undefined;
      if (alias && alias.id !== item.id && readAsyncQuestions(alias)) items.delete(alias.id);
      const previous = items.get(item.id) || alias;
      items.set(item.id, {
        ...previous,
        ...item,
        ...(previous?.questionState === "earlier" ? { questionState: "earlier" } : {}),
      });
    }
    const ordered = [...items.values()];
    placeJournalQuestions(ordered, questions);
    turns.set(turn.id, { ...turn, items: ordered });
  }
}

export function mergeConversationHistory(
  previous: Thread | null | undefined,
  response: { thread: Thread; history?: History },
  { page = false } = {},
): DataView<Conversation> {
  const { thread, history } = response;
  if (!history) return { ...thread, turns: thread.turns ?? [] };
  const removed = new Set(history.removedItemIds || []);
  const turns = new Map<string, Turn>();
  const preserveLoadedHistory = containsOlderPage(previous, history);
  if (history.mode !== "snapshot" || preserveLoadedHistory)
    for (const turn of previous?.turns || [])
      turns.set(
        turn.id,
        removed.size
          ? {
              ...turn,
              items: (turn.items || []).filter((item) => !removed.has(`${turn.id}:${item.id}`)),
            }
          : turn,
      );
  applyHistoryUpdates(turns, history.turns || []);
  addQuestionSupplements(turns, history.questionTurns || []);
  const keepPageBoundary = preserveLoadedHistory || history.preserveOlderPages;
  return {
    ...previous,
    ...response.thread,
    turns: retireAnsweredAsyncQuestions(
      [...turns.values()].sort((a, b) => (a.historyOrder ?? Infinity) - (b.historyOrder ?? Infinity)),
    ),
    history: {
      revision: page ? previous?.history?.revision : history.revision,
      nextCursor: keepPageBoundary ? previous?.history?.nextCursor : history.nextCursor,
      oldestItemId: keepPageBoundary ? previous?.history?.oldestItemId : history.oldestItemId,
      totalItems: Math.max(Number(previous?.history?.totalItems) || 0, Number(history.totalItems) || 0),
    },
  };
}
