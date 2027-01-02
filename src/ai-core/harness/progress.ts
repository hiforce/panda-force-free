import type { TimelineTypes, TimelineEvent } from "../conversation/events.js";

import type { AgentEvent } from "./events.js";
export type ActivityProgress<A> = Extract<AgentEvent<A, string>, { type: "progress" }>;
export type ProgressRecord = {
  id: string;
  status: ActivityProgress<unknown>["status"];
  textBytes?: number;
  truncated?: true;
};

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { ignoreBOM: true });
const limit = 64 * 1024;

function progressChunk(text: string, previous: ProgressRecord | undefined) {
  // Bound the retained output of one activity, independent of what the engine executes.
  const used = previous?.textBytes ?? 0;
  const buffer = new Uint8Array(Math.min(text.length * 3, Math.max(0, limit - used)));
  const { read, written } = encoder.encodeInto(text, buffer);
  const chunk = decoder.decode(buffer.subarray(0, written));
  const truncated = previous?.truncated || read < text.length;
  return { used, chunk, written, truncated, newlyTruncated: truncated && !previous?.truncated };
}
function progressText(event: ActivityProgress<unknown>, previous: ProgressRecord | undefined) {
  const text = previous?.truncated ? "" : (event.delta ?? (!previous?.textBytes ? event.finalText : undefined) ?? "");
  return text;
}
/** Persist a single bounded progress stream. Assign an ID once and do not reopen terminal steps. */
export function recordProgress<T extends TimelineTypes>(
  run: { id: string; runtimeId: string; model: string | null },
  event: ActivityProgress<T["activity"]>,
  previous: ProgressRecord | undefined,
  lastSeq: number,
  now: number,
  newId: () => string,
) {
  if (previous && previous.status !== "running") return;
  const text = progressText(event, previous);
  if (previous && previous.status === event.status && !text) return;
  const id = previous?.id ?? newId();
  const events: TimelineEvent<T>[] = [];
  const { used, chunk, written, truncated, newlyTruncated } = progressChunk(text, previous);
  if (!previous) {
    const seq = ++lastSeq;
    events.push({
      type: "message",
      seq,
      message: {
        id,
        seq,
        role: "tool",
        runId: run.id,
        runtimeId: run.runtimeId,
        model: run.model,
        activity: event.activity,
        text: chunk,
        attachments: [],
        status: event.status,
        createdAt: now,
      },
    });
  } else {
    if (chunk) events.push({ type: "text", seq: ++lastSeq, messageId: id, text: chunk, activity: event.activity });
    if (previous.status !== event.status)
      events.push({ type: "status", seq: ++lastSeq, messageId: id, status: event.status, activity: event.activity });
  }
  // Even a zero-length prefix must close the stream to later, smaller characters.
  if (events.length || newlyTruncated) {
    const entry: ProgressRecord = {
      id,
      status: event.status,
      textBytes: used + written,
      ...(truncated ? { truncated: true } : {}),
    };
    return { lastSeq, events, entry };
  }
}
