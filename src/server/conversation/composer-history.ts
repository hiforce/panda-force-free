import { stripSessionSkillContext } from "../../shared/session-skills.js";
import { open, type FileHandle } from "node:fs/promises";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { errorCode } from "../../shared/errors.js";
import { stripAttachmentWorkspaceContext } from "../../shared/attachment-workspace.js";
import { isRecord } from "../../shared/records.js";

interface ComposerHistoryOptions {
  maxBytes?: number;
  limit?: number;
  includeSession?: (id: string) => Promise<boolean>;
}

async function readWindow(file: FileHandle, start: number, end: number) {
  const buffer = Buffer.alloc(end - start);
  let read = 0;
  while (read < buffer.length) {
    const { bytesRead } = await file.read(buffer, read, buffer.length - read, start + read);
    if (!bytesRead) break;
    read += bytesRead;
  }
  return buffer.subarray(0, read);
}

function parsePrompt(line: string) {
  try {
    const value: unknown = JSON.parse(line);
    if (!isRecord(value) || typeof value.text !== "string" || !value.text) return null;
    return { text: value.text, sessionId: value.session_id };
  } catch {
    // A malformed or still-being-written record is not a prompt.
    return null;
  }
}

async function canReadPrompt(
  sessionId: unknown,
  includeSession: NonNullable<ComposerHistoryOptions["includeSession"]>,
  decisions: Map<string, boolean>,
) {
  if (typeof sessionId !== "string" || !sessionId) return false;
  const previous = decisions.get(sessionId);
  if (previous !== undefined) return previous;
  const allowed = await includeSession(sessionId);
  decisions.set(sessionId, allowed);
  return allowed;
}

function visiblePrompt(text: string) {
  return stripSessionSkillContext(stripAttachmentWorkspaceContext(text));
}

function invalidHistoryCursor() {
  return Object.assign(new Error("Invalid input history cursor"), { code: "composer_history_cursor" });
}

async function resolveHistoryCursor(
  cursor: string,
  identity: string,
  size: number,
  anchor: (end: number) => Promise<string>,
) {
  if (typeof cursor !== "string" || cursor.length > 256 || !/^[A-Za-z0-9_-]+$/.test(cursor))
    throw invalidHistoryCursor();
  let payload: unknown;
  try {
    payload = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8"));
  } catch {
    throw invalidHistoryCursor();
  }
  if (!Array.isArray(payload) || payload.length !== 4) throw invalidHistoryCursor();
  const [version, reference, end, digest]: unknown[] = payload;
  if (
    version !== 1 ||
    reference !== identity ||
    typeof end !== "number" ||
    !Number.isSafeInteger(end) ||
    end < 0 ||
    end > size ||
    digest !== (await anchor(end))
  )
    throw invalidHistoryCursor();
  return end;
}

// Read a bounded tail so a large CLI history cannot block the browser or server.
export async function readComposerHistory(codexHome: string, options: ComposerHistoryOptions = {}) {
  const { maxBytes = 4 * 1024 * 1024, limit = 1000, includeSession } = options;
  let file: FileHandle | undefined;
  try {
    file = await open(join(codexHome, "history.jsonl"), "r");
    const { size } = await file.stat();
    const start = Math.max(0, size - maxBytes);
    const lines = (await readWindow(file, start, size)).toString("utf8").split("\n");
    if (start) lines.shift(); // The first line may have been cut mid-record.
    const entries: { text: string }[] = [],
      decisions = new Map<string, boolean>();
    for (const line of lines) {
      const prompt = parsePrompt(line);
      if (!prompt || (includeSession && !(await canReadPrompt(prompt.sessionId, includeSession, decisions)))) continue;
      const text = visiblePrompt(prompt.text);
      if (text) entries.push({ text });
    }
    return entries.slice(-limit);
  } catch (error) {
    if (errorCode(error) === "ENOENT") return [];
    throw error;
  } finally {
    await file?.close();
  }
}

/** Read intact recent prompts only when requested, continuing backwards through a stable file cursor. */
export async function readComposerHistoryPage(
  codexHome: string,
  options: ComposerHistoryOptions & { cursor?: string; byteBudget?: number } = {},
) {
  const { cursor, limit = 20, maxBytes = 4 * 1024 * 1024, byteBudget = 32 * 1024, includeSession } = options;
  if (
    !Number.isSafeInteger(limit) ||
    limit < 1 ||
    limit > 50 ||
    !Number.isSafeInteger(maxBytes) ||
    maxBytes < 1 ||
    !Number.isSafeInteger(byteBudget) ||
    byteBudget < 1
  )
    throw invalidHistoryCursor();
  let file: FileHandle | undefined;
  try {
    const source = await open(join(codexHome, "history.jsonl"), "r");
    file = source;
    const stat = await source.stat();
    const identity = createHash("sha256")
      .update(`${stat.dev}:${stat.ino}:${stat.birthtimeMs}`)
      .digest("hex")
      .slice(0, 24);
    const anchor = async (end: number) => {
      const buffer = Buffer.alloc(Math.min(128, end));
      const { bytesRead } = await source.read(buffer, 0, buffer.length, end - buffer.length);
      return createHash("sha256").update(buffer.subarray(0, bytesRead)).digest("hex").slice(0, 24);
    };
    const end = cursor === undefined ? stat.size : await resolveHistoryCursor(cursor, identity, stat.size, anchor);
    if (!end) return { entries: [], nextCursor: null };
    const start = Math.max(0, end - maxBytes);
    const buffer = await readWindow(source, start, end);
    const entries: { text: string }[] = [],
      decisions = new Map<string, boolean>();
    let position = buffer.length,
      consumed = end,
      bytes = 0;
    while (position > 0) {
      if (buffer[position - 1] === 10) position--;
      if (!position) {
        consumed = start;
        break;
      }
      const previous = buffer.lastIndexOf(10, position - 1),
        begin = previous + 1;
      // Re-read the incomplete oldest line in the next bounded window instead of dropping it.
      if (start && previous < 0) {
        consumed = start + position;
        break;
      }
      const prompt = parsePrompt(buffer.subarray(begin, position).toString("utf8"));
      const text =
        prompt && (!includeSession || (await canReadPrompt(prompt.sessionId, includeSession, decisions)))
          ? visiblePrompt(prompt.text)
          : "";
      if (text) {
        const item = { text },
          size = Buffer.byteLength(JSON.stringify(item)) + 1;
        // A single requested prompt remains intact even when it exceeds the normal page target.
        if (entries.length && bytes + size > byteBudget) break;
        entries.unshift(item);
        bytes += size;
      }
      consumed = start + begin;
      position = previous;
      if (entries.length >= limit) break;
    }
    if (consumed === end && !entries.length)
      throw Object.assign(new Error("Input history record exceeds the read window"), {
        code: "composer_history_unavailable",
      });
    const nextCursor =
      consumed > 0
        ? Buffer.from(JSON.stringify([1, identity, consumed, await anchor(consumed)])).toString("base64url")
        : null;
    return { entries, nextCursor };
  } catch (error) {
    if (errorCode(error) === "ENOENT") {
      if (cursor !== undefined) throw invalidHistoryCursor();
      return { entries: [], nextCursor: null };
    }
    throw error;
  } finally {
    await file?.close();
  }
}
