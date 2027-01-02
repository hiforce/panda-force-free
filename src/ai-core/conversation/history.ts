import { utf8ByteLength } from "../internal/utf8.js";

import type { HistoryEvent, HistoryMessage } from "./events.js";

export interface HistoryWindow {
  afterSeq: number;
  exclude: readonly string[];
  earlierHistoryOmitted: boolean;
  maxBytes?: number;
  maxMessages?: number;
}
/** A handoff is a bounded selection with provenance, never an upload of workspace files or the raw transcript. */
export interface Handoff<T> {
  schema: 1;
  afterSeq: number;
  throughSeq: number;
  earlierHistoryOmitted: boolean;
  clipped: boolean;
  messages: Array<{
    role: HistoryMessage["role"];
    runtime: string;
    seq: number;
    content: string;
    status: HistoryMessage["status"];
    timestamp: string | null;
    attachments: Array<{ id: string; name: string; kind: string }>;
    tools?: T[];
  }>;
}
const MAX_CONTENT_SERIALIZED_BYTES = 8192;

function sliceCodeUnitsSafe(text: string, maxCodeUnits: number): string {
  if (maxCodeUnits <= 0) return "";
  if (maxCodeUnits >= text.length) return text;
  let end = maxCodeUnits;
  const code = text.charCodeAt(end - 1);
  // Never split a UTF-16 surrogate pair when truncating text.
  if (code >= 0xd800 && code <= 0xdbff) end--;
  return text.slice(0, end);
}

function fitSerializedContent(text: string, fits: (candidate: string) => boolean): string {
  if (fits(text)) return text;
  let lo = 0;
  let hi = text.length;
  while (lo < hi) {
    const mid = Math.floor((lo + hi + 1) / 2);
    const candidate = sliceCodeUnitsSafe(text, mid);
    if (candidate.length <= lo) {
      if (mid + 1 <= hi) {
        const next = sliceCodeUnitsSafe(text, mid + 1);
        if (fits(next)) {
          lo = next.length;
          continue;
        }
      }
      hi = lo;
      continue;
    }
    if (fits(candidate)) lo = candidate.length;
    else hi = candidate.length - 1;
  }
  return sliceCodeUnitsSafe(text, lo);
}

function shrinkAttachments<T>(view: Handoff<T>["messages"][number], over: () => boolean) {
  let clipped = false;
  if (view.attachments.length && over()) {
    for (const attachment of view.attachments) {
      if (attachment.name.length > 64) {
        attachment.name = sliceCodeUnitsSafe(attachment.name, 64);
        clipped = true;
      }
    }
    while (view.attachments.length && over()) {
      view.attachments.pop();
      clipped = true;
    }
  }
  return clipped;
}
function trimHandoffViewMetadata<T>(
  view: Handoff<T>["messages"][number],
  result: Handoff<T>["messages"],
  maxBytes: number,
  baseBytes: number,
  serializedBytes: (selected: Handoff<T>["messages"], isClipped: boolean) => number,
): boolean {
  let clipped = false;
  const metadataBudget = Math.min(maxBytes - 16, baseBytes + Math.max(128, Math.floor((maxBytes - baseBytes) / 2)));
  while (view.tools?.length && serializedBytes([view, ...result], true) > metadataBudget) {
    view.tools.pop();
    if (!view.tools.length) delete view.tools;
    clipped = true;
  }
  if (shrinkAttachments(view, () => serializedBytes([view, ...result], true) > metadataBudget)) clipped = true;
  while (view.tools?.length && serializedBytes([view, ...result], true) >= maxBytes) {
    view.tools.pop();
    if (!view.tools.length) delete view.tools;
    clipped = true;
  }
  while (view.attachments.length && serializedBytes([view, ...result], true) >= maxBytes) {
    view.attachments.pop();
    clipped = true;
  }
  return clipped;
}

function replayForHandoff<A>(events: readonly HistoryEvent<A>[]) {
  const messages = new Map<string, HistoryMessage<A>>();
  for (const event of events) {
    if (event.type === "message") messages.set(event.message.id, { ...event.message });
    else {
      let message = messages.get(event.messageId);
      if (!message && event.type === "text" && !event.activity) {
        message = {
          id: event.messageId,
          seq: event.seq,
          role: "assistant",
          text: "",
          runId: "",
          runtimeId: "earlier",
          attachments: [],
          status: "complete",
          createdAt: 0,
        };
        messages.set(event.messageId, message);
      }
      if (message && event.type === "text") {
        if (event.replyPart && event.replyPart !== message.replyPart) {
          message.text = "";
          message.replyPart = event.replyPart;
        }
        message.text += event.text;
      } else if (message && event.type === "status") {
        message.status = event.status;
        if (event.activity) message.activity = event.activity;
      }
    }
  }
  return messages;
}
function toolSummaries<A, T>(
  messages: Map<string, HistoryMessage<A>>,
  input: HistoryWindow,
  summarizeTool: (message: HistoryMessage<A>) => T | null,
) {
  // Pair tool execution summaries back onto their owning assistant run so handoff preserves role/tool context.
  const toolsByRun = new Map<string, T[]>();
  for (const message of messages.values()) {
    if (
      message.role !== "tool" ||
      !message.runId ||
      message.seq <= input.afterSeq ||
      input.exclude.includes(message.id)
    )
      continue;
    const summary = summarizeTool(message);
    if (summary === null) continue;
    const list = toolsByRun.get(message.runId) ?? [];
    if (list.length < 8) list.push(summary);
    toolsByRun.set(message.runId, list);
  }
  return toolsByRun;
}
function handoffMessage<A, T>(message: HistoryMessage<A>, toolsByRun: Map<string, T[]>) {
  const pairedTools = message.role === "assistant" && message.runId ? toolsByRun.get(message.runId) : undefined;
  const view: Handoff<T>["messages"][number] = {
    role: message.role,
    runtime: message.runtimeId,
    seq: message.seq,
    content: "",
    status: message.status,
    timestamp:
      message.sourceTimestampKnown !== false && message.createdAt > 0
        ? new Date(message.createdAt).toISOString()
        : null,
    attachments: message.attachments.map(({ id, name, kind }) => ({ id, name, kind })),
    ...(pairedTools?.length ? { tools: [...pairedTools] } : {}),
  };
  return view;
}
/** Supply ordered events from one authorized conversation. Filter attachments and tools upstream. Apply product redaction after replay. */
export function buildHandoff<A, T>(
  events: readonly HistoryEvent<A>[],
  input: HistoryWindow,
  visibleText: (text: string) => string,
  summarizeTool: (message: HistoryMessage<A>) => T | null,
): Handoff<T> {
  const maxBytes = Math.min(128 * 1024, Math.max(512, input.maxBytes ?? 32 * 1024)),
    maxMessages = Math.min(64, input.maxMessages ?? 16);
  const messages = replayForHandoff(events);
  const toolsByRun = toolSummaries(messages, input, summarizeTool);
  const eligible = [...messages.values()]
    .map((message) => ({ ...message, text: visibleText(message.text) }))
    .filter(
      (message) =>
        message.seq > input.afterSeq &&
        !input.exclude.includes(message.id) &&
        !!message.text &&
        message.role !== "tool",
    );
  const throughSeq = events.at(-1)?.seq ?? input.afterSeq;
  const snapshot = (selected: Handoff<T>["messages"], isClipped: boolean): Handoff<T> => ({
    schema: 1,
    afterSeq: input.afterSeq,
    throughSeq,
    earlierHistoryOmitted: input.earlierHistoryOmitted || eligible.length > selected.length,
    clipped: isClipped,
    messages: selected,
  });
  const serializedBytes = (selected: Handoff<T>["messages"], isClipped: boolean) =>
    utf8ByteLength(JSON.stringify(snapshot(selected, isClipped)));

  const result: Handoff<T>["messages"] = [];
  let clipped = false;
  for (const message of eligible.reverse()) {
    if (result.length >= maxMessages) {
      clipped = true;
      break;
    }
    const baseBytes = serializedBytes(result, clipped);
    if (baseBytes >= maxBytes) {
      clipped = true;
      break;
    }
    const view = handoffMessage(message, toolsByRun);
    if (trimHandoffViewMetadata(view, result, maxBytes, baseBytes, serializedBytes)) clipped = true;
    const fullFits =
      utf8ByteLength(JSON.stringify(message.text)) <= MAX_CONTENT_SERIALIZED_BYTES &&
      serializedBytes([{ ...view, content: message.text }, ...result], clipped) <= maxBytes;
    if (fullFits) {
      view.content = message.text;
    } else {
      view.content = fitSerializedContent(
        message.text,
        (candidate) =>
          utf8ByteLength(JSON.stringify(candidate)) <= MAX_CONTENT_SERIALIZED_BYTES &&
          serializedBytes([{ ...view, content: candidate }, ...result], true) <= maxBytes,
      );
      if (!view.content) {
        clipped = true;
        break;
      }
      clipped = true;
    }
    result.unshift(view);
  }
  return snapshot(result, clipped);
}
