import type { TimelineMessage, TimelineTypes, TurnReceipt, TurnStatus } from "./events.js";

export type TimelineState = "inProgress" | "completed" | "interrupted" | "failed";
export type TimelineEntry<T extends TimelineTypes> =
  | { kind: "user"; message: TimelineMessage<T> }
  | { kind: "answer"; message: TimelineMessage<T>; phase: "commentary" | "final_answer" }
  | { kind: "activity"; message: TimelineMessage<T> }
  | { kind: "tool"; message: TimelineMessage<T> }
  | { kind: "thinking" };

export interface TimelineItem<P> {
  id: string;
  historyOrder: number;
  status?: TimelineState;
  payload: P;
}
export interface TimelineTurn<P, E extends string> {
  id: string;
  historyOrder: number;
  status: TimelineState;
  startedAtMs: number;
  completedAtMs?: number;
  error?: E;
  items: TimelineItem<P>[];
}

function turnState(status: TurnStatus): TimelineState {
  switch (status) {
    case "prepared":
    case "dispatching":
    case "running":
      return "inProgress";
    case "complete":
      return "completed";
    case "cancelled":
      return "interrupted";
    default:
      return "failed";
  }
}

/**
 * Group an authorized conversation window. The adapter explicitly selects each payload;
 * undefined suppresses the item. Internal run IDs, order and errors remain private.
 */
export function projectTimeline<T extends TimelineTypes, P>(
  messages: readonly TimelineMessage<T>[],
  receipt: TurnReceipt<T["error"]> | null,
  present: (entry: TimelineEntry<T>, itemId: string) => P | undefined,
  history?: ReadonlyMap<string, TurnReceipt<T["error"]>>,
): TimelineTurn<P, T["error"]>[] {
  type Turn = TimelineTurn<P, T["error"]>;
  const turns = new Map<string, Turn>();
  let assistantOrder: number | undefined;
  function add(turn: Turn, entry: TimelineEntry<T>, id: string, historyOrder: number, status?: TimelineState) {
    const payload = present(entry, id);
    if (payload !== undefined) turn.items.push({ id, historyOrder, ...(status ? { status } : {}), payload });
  }
  function addMessage(turn: Turn, message: TimelineMessage<T>) {
    if (message.role === "user") {
      add(turn, { kind: "user", message }, message.id, message.seq);
    } else if (message.role === "assistant") {
      turn.status = turnState(message.status);
      if (message.error) turn.error = message.error;
      if (receipt?.id === turn.id) assistantOrder = message.seq;
      if (message.text) {
        const phase = message.replyPart && message.status !== "complete" ? "commentary" : "final_answer";
        add(turn, { kind: "answer", message, phase }, message.replyPart ?? message.id, message.replySeq ?? message.seq);
      }
    } else {
      const status =
        message.status === "running" ? "inProgress" : message.status === "complete" ? "completed" : "failed";
      add(turn, { kind: message.activity ? "activity" : "tool", message }, message.id, message.seq, status);
    }
  }
  function applyReceipt(latest: Turn) {
    // The durable receipt also applies when the page begins in the middle of a tool call.

    const outcome = latest.id === receipt?.id ? receipt : history?.get(latest.id);
    if (!outcome || outcome.id !== latest.id) return;
    latest.status = turnState(outcome.status);
    latest.startedAtMs = outcome.createdAt;
    if (latest.status !== "inProgress") latest.completedAtMs = outcome.updatedAt;
    if (outcome.error && latest.status === "failed") latest.error = outcome.error;
    else delete latest.error;
    if (latest.id === receipt?.id && typeof outcome.thinking === "boolean") {
      add(
        latest,
        { kind: "thinking" },
        latest.id + ":thinking",
        assistantOrder ?? latest.historyOrder,
        outcome.thinking && latest.status === "inProgress" ? "inProgress" : "completed",
      );
    }
  }
  for (const message of messages) {
    let turn = turns.get(message.runId);
    if (!turn) {
      turn = {
        id: message.runId,
        historyOrder: message.seq,
        status: "completed",
        startedAtMs: message.createdAt,
        items: [],
      };
      turns.set(message.runId, turn);
    }
    addMessage(turn, message);
  }
  for (const turn of turns.values()) applyReceipt(turn);
  for (const turn of turns.values()) {
    turn.items.sort((a, b) => a.historyOrder - b.historyOrder);
    if (turn.status === "inProgress") continue;
    for (const item of turn.items) if (item.status === "inProgress") item.status = "interrupted";
  }
  return [...turns.values()];
}
