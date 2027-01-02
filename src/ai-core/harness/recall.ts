import { buildHandoff } from "../conversation/history.js";
import type { HistoryEvent } from "../conversation/events.js";

export const memoryViews = ["search", "topics", "get", "sources", "related"] as const;
export type MemoryView = (typeof memoryViews)[number];
function validateRequest(args: unknown) {
  if (
    !args ||
    typeof args !== "object" ||
    Array.isArray(args) ||
    Object.keys(args).some((k) => !["query", "view", "id"].includes(k))
  )
    throw Error("Invalid memory request");
}
export function memoryQuery(args: unknown) {
  validateRequest(args);
  const { query, view = "search", id } = args as Record<string, unknown>;
  if (
    typeof query !== "string" ||
    !query.trim() ||
    query.length > 320 ||
    !memoryViews.includes(view as MemoryView) ||
    (id !== undefined && (typeof id !== "string" || !id || id.length > 256)) ||
    ((view === "get" || view === "sources") && !id)
  )
    throw Error("Invalid memory request");
  return { query: query.trim(), view: view as MemoryView, id: id as string | undefined };
}

type Exchange = { id: string; user: string; answer: string };
// Adapt completed authorized pairs to the same event window as a Harness change.
// Never carry a response without its question or reuse a clipped answer as evidence.
export function completedHandoff(history: readonly Exchange[], maxBytes = 10240) {
  const events: HistoryEvent<never>[] = [];
  function add(runId: string, role: "user" | "assistant", text: string) {
    const seq = events.length + 1;
    events.push({
      type: "message",
      seq,
      message: {
        id: String(seq),
        runId,
        seq,
        role,
        text,
        status: "complete",
        runtimeId: "chat",
        createdAt: 0,
        attachments: [],
      },
    });
  }
  for (const h of history) {
    add(h.id, "user", h.user);
    add(h.id, "assistant", h.answer);
  }
  const view = buildHandoff(
    events,
    { afterSeq: 0, exclude: [], earlierHistoryOmitted: false, maxBytes, maxMessages: 64 },
    (s) => s,
    () => null,
  );
  const selected = new Map(view.messages.map((m) => [m.seq, m.content]));
  return history.filter((h, i) => selected.get(2 * i + 1) === h.user && selected.get(2 * i + 2) === h.answer);
}

export function narrowTopicKeys(allowed: readonly string[], query: string, limit: number) {
  if (!Number.isSafeInteger(limit) || limit <= 0) throw Error("invalidTopicScope");
  const topics = [...new Set(query.split(",").map((key) => key.trim()))];
  if (!topics.length || topics.length > limit || topics.some((key) => !key || !allowed.includes(key)))
    throw Error("invalidTopicScope");
  return topics;
}
