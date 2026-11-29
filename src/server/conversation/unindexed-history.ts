import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { isRecord } from "../../shared/records.js";
import type { HistoryPage } from "./legacy-history.js";
import { contentText } from "./rollout-items.js";

const PAGE_BYTES = 8 * 1024 * 1024;
const MAX_MESSAGE_BYTES = 512 * 1024;

function messageFromLine(line: Buffer): HistoryPage["data"][number] | null {
  if (!line.length || line.length > MAX_MESSAGE_BYTES) return null;
  let event: unknown;
  try {
    event = JSON.parse(line.toString("utf8"));
  } catch {
    // A writer may still be appending the last record.
    return null;
  }
  if (!isRecord(event) || event.type !== "event_msg" || !isRecord(event.payload)) return null;
  const { type, turn_id: turnId, item } = event.payload;
  if (type !== "item_completed" || typeof turnId !== "string" || !isRecord(item) || typeof item.id !== "string")
    return null;
  if (item.type === "UserMessage" && Array.isArray(item.content)) {
    const content = item.content.filter(
      (part) =>
        isRecord(part) &&
        ["text", "image", "localImage", "local_image", "mention", "skill"].includes(String(part.type)),
    );
    return content.length ? { turnId, item: { id: item.id, type: "userMessage", content }, startedAtMs: null } : null;
  }
  if (item.type === "AgentMessage") {
    const text = contentText(item.content);
    const message = { id: item.id, type: "agentMessage", text, phase: item.phase };
    return text ? { turnId, item: message, startedAtMs: null } : null;
  }
  return null;
}

// A paginated thread may have a rollout but no projected rows. Recover a
// bounded window of its persisted conversation without writing the index.
export async function readUnindexedHistory(path: string, limit: number, cursor?: string): Promise<HistoryPage> {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = await file.stat();
    if (!info.isFile()) throw new Error("Invalid conversation history file");
    const { ino, size } = info;
    const [expectedInode, requestedEnd] = cursor ? cursor.split(":").map(Number) : [ino, size];
    if (expectedInode !== ino || !Number.isSafeInteger(requestedEnd) || requestedEnd < 0 || requestedEnd > size)
      throw new Error("History cursor expired; refresh the conversation");
    const start = Math.max(0, requestedEnd - PAGE_BYTES);
    const bytes = Buffer.allocUnsafe(requestedEnd - start);
    let read = 0;
    while (read < bytes.length) {
      const { bytesRead } = await file.read(bytes, read, bytes.length - read, start + read);
      if (!bytesRead) throw new Error("History cursor expired; refresh the conversation");
      read += bytesRead;
    }
    const data: HistoryPage["data"] = [];
    let position = bytes.length;
    // Codex terminates persisted records with a newline. Wait for partial appends.
    if (!cursor && position > 0 && bytes[position - 1] !== 10) position = bytes.lastIndexOf(10) + 1;
    let before = start + position;
    while (position > 0 && data.length < limit) {
      // Search for a separator strictly before the end of this record.
      const end = bytes[position - 1] === 10 ? position - 1 : position;
      const separator = end > 0 ? bytes.lastIndexOf(10, end - 1) : -1;
      if (separator < 0 && start > 0) {
        // Reread the leading partial record in the next window when possible.
        before = start + position < requestedEnd ? start + position : start;
        break;
      }
      const record = messageFromLine(bytes.subarray(separator + 1, end));
      if (record) data.push(record);
      position = separator + 1;
      before = start + position;
    }
    return { data, nextCursor: before > 0 && before < requestedEnd ? `${ino}:${before}` : null };
  } finally {
    await file.close();
  }
}
