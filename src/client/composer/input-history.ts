import { canonicalAttachmentUrl } from "../../shared/attachment-urls.js";
import { isRecord } from "../../shared/records.js";
import type { ComposerHistory, HistoryEntry } from "../contracts/repositories.js";
import { request } from "../core/http-client.js";
import { HttpJsonError, readJsonResponse } from "../core/http-json.js";

// Match the CLI's empty-or-unedited-recall gate, including multiline boundaries.
export function createComposerHistory(): ComposerHistory {
  let persistent: HistoryEntry[] = [];
  let replay: HistoryEntry[] = [];
  const local: HistoryEntry[] = [];
  let cursor: number | null = null;
  let lastText: string | null = null;
  const reset = () => {
    cursor = null;
    lastText = null;
  };
  const copy = (entry: HistoryEntry): HistoryEntry => ({
    text: entry.text,
    mentions: (entry.mentions || []).map((mention) => ({ ...mention })),
    ...(entry.attachments?.length ? { attachments: entry.attachments.map((attachment) => ({ ...attachment })) } : {}),
  });
  const valid = (entry: HistoryEntry) => typeof entry?.text === "string" && (entry.text || entry.attachments?.length);
  const key = (entry: HistoryEntry) =>
    JSON.stringify([
      entry.text,
      (entry.attachments || []).map((attachment) => [
        attachment.kind,
        attachment.path || canonicalAttachmentUrl(attachment.url) || attachment.url,
      ]),
    ]);
  const entries = () => {
    const known = new Set([...persistent, ...local].map(key));
    return [...persistent, ...replay.filter((entry) => !known.has(key(entry))), ...local];
  };
  return {
    reset,
    setPersistent(values) {
      persistent = values.filter(valid).map(copy);
      reset();
    },
    prependPersistent(values) {
      const current = cursor === null ? null : entries()[cursor];
      const previousCursor = cursor;
      persistent = [...values.filter(valid).map(copy), ...persistent];
      if (current) cursor = entries().findLastIndex((entry) => key(entry) === key(current));
      else if (previousCursor !== null) cursor = entries().length;
    },
    canReadOlder(text, selectionStart, selectionEnd = selectionStart) {
      return (
        selectionStart === selectionEnd &&
        (!text || (text === lastText && (selectionStart === 0 || selectionStart === text.length))) &&
        (cursor === 0 || !entries().length)
      );
    },
    setReplay(values) {
      replay = values.filter(valid).map(copy);
      reset();
    },
    record(entry) {
      if (!valid(entry)) return;
      const value = copy(entry);
      if (JSON.stringify(local.at(-1)) !== JSON.stringify(value)) local.push(value);
      reset();
    },
    navigate(direction, text, selectionStart, selectionEnd = selectionStart) {
      const history = entries();
      if (!history.length || selectionStart !== selectionEnd) return null;
      if (text && (text !== lastText || (selectionStart !== 0 && selectionStart !== text.length))) return null;
      let next: number;
      if (direction < 0) {
        if (cursor === 0) return null;
        next = cursor === null ? history.length - 1 : cursor - 1;
      } else {
        if (cursor === null) return null;
        next = cursor + 1;
      }
      if (next >= history.length) {
        reset();
        return { text: "", mentions: [] };
      }
      cursor = next;
      lastText = history[next].text;
      return copy(history[next]);
    },
  };
}

interface HistoryPage {
  entries: HistoryEntry[];
  nextCursor: string | null;
}

const maxHistoryPagesPerRead = 4;

function isHistoryPage(value: unknown): value is HistoryPage {
  return (
    isRecord(value) &&
    Array.isArray(value.entries) &&
    value.entries.every((entry) => isRecord(entry) && typeof entry.text === "string") &&
    (value.nextCursor === null || (typeof value.nextCursor === "string" && value.nextCursor.length > 0))
  );
}

export function createInputHistory() {
  const composerHistory = createComposerHistory();
  let historyCursor: string | null | undefined;
  let historyRead: Promise<void> | null = null;
  function loadComposerHistory() {
    if (historyRead) return historyRead;
    if (historyCursor === null) return Promise.resolve();
    historyRead = (async () => {
      const signal = AbortSignal.timeout(15000);
      const start = historyCursor;
      const visited = new Set([start]);
      for (let page = 0; page < maxHistoryPagesPerRead; page++) {
        signal.throwIfAborted();
        const query = new URLSearchParams({ limit: "20" });
        if (historyCursor) query.set("cursor", historyCursor);
        const response = await request("/api/composer/history?" + query, {
          cache: "no-store",
          signal,
        });
        if (!response.ok) {
          if (response.status === 409) historyCursor = undefined;
          if (response.status === 401 || response.status === 403) composerHistory.setPersistent([]);
          void response.body?.cancel().catch(() => {});
          throw new HttpJsonError(response.status, null);
        }
        const data: unknown = await readJsonResponse(response);
        if (!isHistoryPage(data)) throw new Error("Invalid input history response");
        if (data.nextCursor !== null && visited.has(data.nextCursor)) {
          historyCursor = start;
          throw new Error("Input history cursor did not advance");
        }
        composerHistory.prependPersistent(data.entries);
        historyCursor = data.nextCursor;
        if (data.entries.length || historyCursor === null) return;
        visited.add(historyCursor);
      }
      // Another explicit recall can continue from the last empty page.
      throw new Error("Input history reached its page limit");
    })().finally(() => {
      historyRead = null;
    });
    return historyRead;
  }

  return { composerHistory, loadComposerHistory };
}
