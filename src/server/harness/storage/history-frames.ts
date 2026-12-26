import { createHash } from "node:crypto";
import { HarnessError, type HarnessHistoryEvent } from "../../../shared/harness/contracts.js";
export const MAX_FRAME = 1024 * 1024;
export function encodeHistory(events: readonly HarnessHistoryEvent[], recordedAtMs: number) {
  const recordedAt = new Date(recordedAtMs).toISOString();
  const times: number[] = [];
  const payload = events
    .map((event) => {
      const value = JSON.stringify(event);
      if (Buffer.byteLength(value) > MAX_FRAME - 256) throw new HarnessError("invalidInput");
      const timestampMs =
        event.type === "message" && event.message.sourceTimestampKnown !== false
          ? event.message.createdAt
          : recordedAtMs;
      const timestamp = new Date(timestampMs).toISOString();
      times.push(timestampMs);
      return (
        JSON.stringify({
          schema: 2,
          recordedAt,
          recordedAtMs,
          timestamp,
          timestampMs,
          event,
          sha256: createHash("sha256")
            .update(JSON.stringify({ timestamp, timestampMs, recordedAt, recordedAtMs, event }))
            .digest("hex"),
        }) + "\n"
      );
    })
    .join("");
  const body = Buffer.from(payload);

  return { body, times };
}
export function historyFrame(line: string): { event: HarnessHistoryEvent; timestampMs: number; retainedAtMs: number } {
  try {
    if (Buffer.byteLength(line) > MAX_FRAME) throw Error();
    const frame = JSON.parse(line) as {
      schema: number;
      event: HarnessHistoryEvent;
      timestamp?: string;
      timestampMs?: number;
      recordedAt?: string;
      recordedAtMs?: number;
      sha256: string;
    };
    const source =
      frame.schema === 2
        ? {
            timestamp: frame.timestamp,
            timestampMs: frame.timestampMs,
            ...(frame.recordedAt !== undefined
              ? { recordedAt: frame.recordedAt, recordedAtMs: frame.recordedAtMs }
              : {}),
            event: frame.event,
          }
        : frame.event;
    if (
      ![1, 2].includes(frame.schema) ||
      createHash("sha256").update(JSON.stringify(source)).digest("hex") !== frame.sha256
    )
      throw Error();
    const timestampMs =
      frame.schema === 2 ? frame.timestampMs : frame.event.type === "message" ? frame.event.message.createdAt : 0;
    if (
      !Number.isSafeInteger(timestampMs) ||
      timestampMs! < 0 ||
      (frame.schema === 2 && new Date(timestampMs!).toISOString() !== frame.timestamp) ||
      (frame.recordedAt !== undefined &&
        (!Number.isSafeInteger(frame.recordedAtMs) || new Date(frame.recordedAtMs!).toISOString() !== frame.recordedAt))
    )
      throw Error();
    return {
      event: frame.event,
      timestampMs: timestampMs!,
      // Pre-timestamp events remain together with the most recent known frame during rotation.
      retainedAtMs: frame.recordedAtMs ?? timestampMs!,
    };
  } catch {
    throw new HarnessError("historyCorrupt", 503);
  }
}
