import { appendHistory } from "./history-append.js";
import { MAX_FRAME, historyFrame, encodeHistory } from "./history-frames.js";
import { queryHarnessHistoryFile } from "./history-query.js";
export { historyFrame, queryHarnessHistoryFile };
import { openHistoryFile, prepareHistoryRotation } from "./history-archive.js";
import { HarnessTimeIndex } from "./time-index.js";
import { createHash } from "node:crypto";

import { mkdir, realpath } from "node:fs/promises";
import { join, resolve, relative, isAbsolute } from "node:path";
import { HarnessError, type HarnessMessage, type HarnessHistoryEvent } from "../../../shared/harness/contracts.js";
import type { HarnessHistory } from "../ports.js";

const MAX_READ = 128 * 1024 * 1024;
const SCAN_CHUNK = 32 * 1024;
async function historyPath(root: string, owner: string, id: string) {
  if (!owner || owner.length > 512 || !/^[a-f0-9-]{36}$/.test(id)) throw new HarnessError("invalidInput");
  const namespace = createHash("sha256").update(owner).digest("hex"),
    base = resolve(root);
  await mkdir(base, { recursive: true, mode: 0o700 });
  const directory = join(base, namespace, id);
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const actual = await realpath(directory),
    distance = relative(await realpath(base), actual);
  if (isAbsolute(distance) || distance.startsWith("..")) throw new HarnessError("forbidden", 403);
  return join(actual, "history.jsonl");
}

/** Private application-owned transcripts are separated by owner and conversation, never native engine paths. */
export class JsonlHarnessHistory implements HarnessHistory {
  constructor(
    private readonly root: string,
    private readonly now: () => number = Date.now,
  ) {}
  /** Reads a bounded complete-frame tail. Huge transcripts never need to be loaded to construct a handoff. */
  async window(
    owner: string,
    id: string,
    committed: number,
    options: { beforeBytes?: number; maxBytes?: number } = {},
  ) {
    const end = options.beforeBytes ?? committed,
      budget = Math.min(8 * 1024 * 1024, Math.max(MAX_FRAME + 1, options.maxBytes ?? 2 * 1024 * 1024));
    if (!Number.isSafeInteger(committed) || committed < 0 || !Number.isSafeInteger(end) || end < 0 || end > committed)
      throw new HarnessError("invalidInput");
    if (!end) return { events: [], startBytes: 0, truncated: false };
    const file = await openHistoryFile(await historyPath(this.root, owner, id));
    try {
      if ((await file.size()) < committed) throw new HarnessError("historyCorrupt", 503);
      let start = Math.max(0, end - budget);
      const body = Buffer.alloc(end - start);
      let offset = 0;
      while (offset < body.length) {
        const result = await file.read(body, offset, body.length - offset, start + offset);
        if (!result.bytesRead) throw new HarnessError("historyCorrupt", 503);
        offset += result.bytesRead;
      }
      if (body.at(-1) !== 10) throw new HarnessError("historyCorrupt", 503);
      let head = 0;
      if (start) {
        head = body.indexOf(10) + 1;
        if (!head) throw new HarnessError("historyCorrupt", 503);
        start += head;
      }
      let previous: number | null = null;
      const events: HarnessHistoryEvent[] = body
        .subarray(head)
        .toString("utf8")
        .split("\n")
        .filter(Boolean)
        .map((line) => {
          try {
            if (Buffer.byteLength(line) > MAX_FRAME) throw Error();
            const frame = historyFrame(line);
            if (!Number.isSafeInteger(frame.event.seq) || (previous !== null && frame.event.seq !== previous + 1))
              throw Error();
            previous = frame.event.seq;
            return frame.event;
          } catch {
            throw new HarnessError("historyCorrupt", 503);
          }
        });
      return { events, startBytes: start, truncated: start > 0 };
    } finally {
      await file.close();
    }
  }
  async scanUserMessages(
    owner: string,
    id: string,
    committed: number,
    afterBytes: number,
    maxMessages: 1 | 2 | 4 | 8 = 8,
  ) {
    validateScan(committed, afterBytes);
    const messages: Array<{ message: HarnessMessage; throughBytes: number }> = [];
    if (afterBytes === committed) return { messages, nextBytes: committed };
    const file = await openHistoryFile(await historyPath(this.root, owner, id));
    try {
      const start = Math.max(0, afterBytes - 1);
      const prefix = afterBytes - start;
      const budget = Math.min(MAX_FRAME + 1, committed - afterBytes) + prefix;
      const bytes = Buffer.allocUnsafe(budget);
      if ((await file.size()) < committed) throw new HarnessError("historyCorrupt", 503);
      if (start + budget === committed) {
        const tail = await file.read(bytes, budget - 1, 1, committed - 1);
        if (tail.bytesRead !== 1 || bytes[budget - 1] !== 10) throw new HarnessError("historyCorrupt", 503);
      }
      let cursor = prefix;
      let searchAt = cursor;
      let filled = 0;
      let previous: number | undefined;
      let count = 0;
      while (count < 256 && (searchAt < filled || filled < budget)) {
        // Small messages usually fill the page before the maximum frame-sized read is needed.
        if (searchAt >= filled) {
          const end = Math.min(budget, Math.max(SCAN_CHUNK, filled * 2));
          while (filled < end) {
            const result = await file.read(bytes, filled, end - filled, start + filled);
            if (!result.bytesRead) throw new HarnessError("historyCorrupt", 503);
            filled += result.bytesRead;
          }
          if (prefix && bytes[0] !== 10) throw new HarnessError("historyCorrupt", 503);
        }
        const newline = bytes.subarray(0, filled).indexOf(10, searchAt);
        if (newline < 0) {
          searchAt = filled;
          continue;
        }
        if (newline === cursor || newline - cursor > MAX_FRAME) throw new HarnessError("historyCorrupt", 503);
        const { event } = historyFrame(bytes.toString("utf8", cursor, newline));
        if (!Number.isSafeInteger(event.seq) || (previous !== undefined && event.seq !== previous + 1))
          throw new HarnessError("historyCorrupt", 503);
        // Keep the last user's final reply in this page. Leave the next user for the next scan.
        if (messages.length === maxMessages && event.type === "message" && event.message.role === "user") break;
        previous = event.seq;
        count++;
        cursor = newline + 1;
        searchAt = cursor;
        if (event.type === "message" && event.message.role === "user")
          messages.push({ message: event.message, throughBytes: start + cursor });
      }
      const nextBytes = start + cursor;
      if (nextBytes <= afterBytes) throw new HarnessError("historyCorrupt", 503);
      return { messages, nextBytes };
    } finally {
      await file.close();
    }
  }
  async messageAt(
    owner: string,
    id: string,
    committed: number,
    { messageId, recordedAt, throughBytes }: { messageId: string; recordedAt: number; throughBytes?: number },
  ) {
    const readAt = async (beforeBytes: number) => {
      const { events } = await this.window(owner, id, committed, { beforeBytes, maxBytes: MAX_FRAME + 1 });
      const event = events.find((item) => item.type === "message" && item.message.id === messageId);
      return event?.type === "message" ? event.message : null;
    };
    const recent = await readAt(throughBytes ?? committed);
    if (recent || throughBytes !== undefined) return recent;
    // Evidence learned before byte locations were stored can use the original submission time.
    const index = new HarnessTimeIndex((await historyPath(this.root, owner, id)) + ".time-index");
    const { blocks } = await index.matching(committed, recordedAt - 60_000, recordedAt + 60_000, 0, 64);
    const distance = ({ from, to }: { from: number; to: number }) => Math.max(from - recordedAt, recordedAt - to, 0);
    blocks.sort((a, b) => distance(a) - distance(b));
    for (const { end } of blocks.slice(0, 10)) {
      if (end === committed) continue;
      const message = await readAt(end);
      if (message) return message;
    }
    return null;
  }
  async prepareRotation(owner: string, id: string, committed: number, signal: AbortSignal) {
    const now = this.now();
    return prepareHistoryRotation(
      await historyPath(this.root, owner, id),
      committed,
      now,
      (line) => {
        const { retainedAtMs, event } = historyFrame(line);
        return { at: retainedAtMs, seq: event.seq };
      },
      signal,
    );
  }
  async reference(owner: string, id: string, committedBytes: number) {
    const path = await historyPath(this.root, owner, id);
    return {
      uri: `pandaforce-history://${id}`,
      path,
      indexPath: path + ".time-index",
      committedBytes,
      format: "PandaForce JSONL v2",
      timestampField: "timestamp",
      sequenceField: "event.seq",
      readOnly: true as const,
    };
  }
  async queryTime(
    owner: string,
    id: string,
    committed: number,
    input: import("../../../shared/harness/contracts.js").HarnessHistoryQuery,
  ) {
    return queryHarnessHistoryFile(await historyPath(this.root, owner, id), committed, input);
  }
  async read(owner: string, id: string, bytes: number): Promise<HarnessHistoryEvent[]> {
    if (!Number.isSafeInteger(bytes) || bytes < 0 || bytes > MAX_READ) throw new HarnessError("historyCorrupt", 503);
    if (!bytes) return [];
    const file = await openHistoryFile(await historyPath(this.root, owner, id));
    try {
      if ((await file.size()) < bytes) throw new HarnessError("historyCorrupt", 503);
      const body = Buffer.alloc(bytes);
      let offset = 0;
      while (offset < bytes) {
        const r = await file.read(body, offset, bytes - offset, offset);
        if (!r.bytesRead) throw new HarnessError("historyCorrupt", 503);
        offset += r.bytesRead;
      }
      if (body.at(-1) !== 10) throw new HarnessError("historyCorrupt", 503);
      let sequence = 0;
      return body
        .toString("utf8")
        .split("\n")
        .filter(Boolean)
        .map((line) => {
          if (Buffer.byteLength(line) > MAX_FRAME) throw new HarnessError("historyCorrupt", 503);
          try {
            const frame = historyFrame(line);
            if (frame.event.seq !== ++sequence) throw Error();
            return frame.event;
          } catch {
            throw new HarnessError("historyCorrupt", 503);
          }
        });
    } finally {
      await file.close();
    }
  }
  /** Caller holds the metadata transaction and execution fence until the returned offset is committed. */
  async append(owner: string, id: string, bytes: number, events: readonly HarnessHistoryEvent[]) {
    if (!Number.isSafeInteger(bytes) || bytes < 0 || bytes > Number.MAX_SAFE_INTEGER - MAX_FRAME)
      throw new HarnessError("historyCorrupt", 503);
    const encoded = encodeHistory(events, this.now());
    return appendHistory(await historyPath(this.root, owner, id), bytes, events, encoded);
  }
}
function validateScan(committed: number, afterBytes: number) {
  if (!Number.isSafeInteger(committed) || !Number.isSafeInteger(afterBytes) || afterBytes < 0 || afterBytes > committed)
    throw new HarnessError("invalidInput");
}
