import { randomUUID } from "node:crypto";
import type { HarnessHistoryEvent, HarnessRun } from "../../shared/harness/contracts.js";
import type { HarnessAgentEvent } from "./ports.js";

export type HarnessProgressEvent = Extract<HarnessAgentEvent, { type: "progress" }>;
export type HarnessProgressRecord = { id: string; status: HarnessProgressEvent["status"]; textBytes?: number };

export function recordHarnessProgress(
  run: HarnessRun,
  event: HarnessProgressEvent,
  previous: HarnessProgressRecord | undefined,
  lastSeq: number,
  now: number,
) {
  if (previous && previous.status !== "running") return;
  const text = event.delta ?? (!previous?.textBytes ? event.finalText : undefined) ?? "";
  if (previous && previous.status === event.status && !text) return;
  const id = previous?.id ?? randomUUID();
  const events: HarnessHistoryEvent[] = [];
  // Bound the retained output of one activity, independent of what the engine executes.
  const used = previous?.textBytes ?? 0;
  const chunk = new TextDecoder().decode(Buffer.from(text).subarray(0, Math.max(0, 64 * 1024 - used)), {
    stream: true,
  });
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
  if (events.length)
    return { lastSeq, events, entry: { id, status: event.status, textBytes: used + Buffer.byteLength(chunk) } };
}
