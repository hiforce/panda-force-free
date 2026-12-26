import { openHistoryFile } from "./history-archive.js";
import { HarnessTimeIndex } from "./time-index.js";
import { historyFrame } from "./history-frames.js";
import { HarnessError, type HarnessHistoryQuery } from "../../../shared/harness/contracts.js";
function validateQuery(committed: number, input: HarnessHistoryQuery) {
  if (
    !Number.isSafeInteger(committed) ||
    committed < 0 ||
    (input.query?.length ?? 0) > 200 ||
    !Number.isFinite(input.from) ||
    !Number.isFinite(input.to) ||
    input.from > input.to
  )
    throw new HarnessError("invalidInput");
  if (!committed) return;
  if (
    (input.limit !== undefined && (!Number.isSafeInteger(input.limit) || input.limit < 1)) ||
    (input.cursor?.afterSeq !== undefined &&
      (!Number.isSafeInteger(input.cursor.afterSeq) || input.cursor.afterSeq < 0))
  )
    throw new HarnessError("invalidInput");
}
export async function queryHarnessHistoryFile(
  path: string,
  committed: number,
  input: import("../../../shared/harness/contracts.js").HarnessHistoryQuery,
): Promise<import("../../../shared/harness/contracts.js").HarnessHistoryPage> {
  validateQuery(committed, input);
  if (!committed) return { records: [], cursor: null, complete: true };
  const index = new HarnessTimeIndex(path + ".time-index");
  const matches = await index.matching(committed, input.from, input.to, input.cursor?.indexOffset ?? 0, 32);
  const limit = Math.min(100, Math.max(1, input.limit ?? 30)),
    records: Array<{
      seq: number;
      timestamp: string;
      type: string;
      messageId: string;
      runtimeId?: string;
      runId?: string;
      text: string;
      truncated: boolean;
    }> = [];
  const file = await openHistoryFile(path);
  let readBytes = 0,
    returnedBytes = 0;
  try {
    for (const block of matches.blocks) {
      if (block.end - block.start > 8 * 1024 * 1024) throw new HarnessError("historyCorrupt", 503);
      if (readBytes + block.end - block.start > 8 * 1024 * 1024)
        return { records, cursor: { indexOffset: block.indexOffset }, complete: false };
      readBytes += block.end - block.start;
      const bytes = Buffer.alloc(block.end - block.start);
      let offset = 0;
      while (offset < bytes.length) {
        const result = await file.read(bytes, offset, bytes.length - offset, block.start + offset);
        if (!result.bytesRead) throw new HarnessError("historyCorrupt", 503);
        offset += result.bytesRead;
      }
      for (const line of bytes.toString("utf8").split("\n").filter(Boolean)) {
        const frame = historyFrame(line),
          event = frame.event;
        if (
          event.seq <= (input.cursor?.afterSeq ?? 0) ||
          frame.timestampMs < input.from ||
          frame.timestampMs > input.to
        )
          continue;
        const content =
          event.type === "message" ? event.message.text : event.type === "text" ? event.text : event.status;
        if (input.query && !content.toLocaleLowerCase().includes(input.query.toLocaleLowerCase())) continue;
        const snippet = new TextDecoder().decode(Buffer.from(content).subarray(0, 2048), { stream: true });
        const snippetBytes = Buffer.byteLength(snippet) + 300;
        if (returnedBytes + snippetBytes > 48 * 1024)
          return {
            records,
            cursor: { indexOffset: block.indexOffset, afterSeq: records.at(-1)?.seq ?? input.cursor?.afterSeq ?? 0 },
            complete: false,
          };
        returnedBytes += snippetBytes;
        records.push({
          seq: event.seq,
          timestamp: new Date(frame.timestampMs).toISOString(),
          runtimeId: event.runtimeId ?? (event.type === "message" ? event.message.runtimeId : undefined),
          runId: event.runId ?? (event.type === "message" ? event.message.runId : undefined),
          type: event.type,
          messageId: event.type === "message" ? event.message.id : event.messageId,
          text: snippet,
          truncated: snippet !== content,
        });
        if (records.length >= limit)
          return { records, cursor: { indexOffset: block.indexOffset, afterSeq: event.seq }, complete: false };
      }
    }
    return {
      records,
      cursor: matches.next === null ? null : { indexOffset: matches.next },
      complete: matches.next === null,
    };
  } finally {
    await file.close();
  }
}
