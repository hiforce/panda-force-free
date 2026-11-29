import { compareMemoryOrder, type MemoryEvidence } from "../records.js";

export function compareGraphEvidence(left: MemoryEvidence, right: MemoryEvidence) {
  if (left.recordedAt === right.recordedAt && left.conversationId === right.conversationId) {
    const bySequence = (left.sourceSequence ?? 0) - (right.sourceSequence ?? 0);
    if (bySequence) return bySequence;
  }
  return compareMemoryOrder(left, right);
}

/** Event updates use authored time. Ordinary conflicting facts keep the review workflow. */
export function memoryEvent(rows: readonly MemoryEvidence[]) {
  if (!rows.length || !rows.every(({ graph, conversationId }) => graph?.event && conversationId)) return;
  const ordered = [...rows].sort(compareGraphEvidence);
  const latest = ordered.at(-1)!;
  const state = latest.graph!.event!;
  const schedule = ordered.findLast(({ graph }) => graph?.event?.date || graph?.event?.time)?.graph?.event;
  return {
    latest,
    newestFirst: ordered.reverse(),
    state: {
      status: state.status,
      ...(schedule?.time ? { time: schedule.time } : {}),
      ...(schedule?.date ? { date: schedule.date } : {}),
    },
  };
}
