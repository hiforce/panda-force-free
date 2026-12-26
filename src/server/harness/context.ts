import type { HarnessActivity, HarnessHistoryEvent, HarnessMessage } from "../../shared/harness/contracts.js";
import { visibleHarnessText } from "../../shared/harness/text.js";

export interface HarnessHandoffToolSummary {
  kind: HarnessActivity["kind"];
  label: string;
  status: HarnessMessage["status"];
}

/** A handoff is a bounded selection with provenance, never an upload of workspace files or the raw transcript. */
export interface HarnessHandoff {
  schema: 1;
  afterSeq: number;
  throughSeq: number;
  earlierHistoryOmitted: boolean;
  clipped: boolean;
  messages: Array<{
    role: HarnessMessage["role"];
    runtime: string;
    seq: number;
    content: string;
    status: HarnessMessage["status"];
    timestamp: string | null;
    attachments: Array<{ id: string; name: string; kind: string }>;
    tools?: HarnessHandoffToolSummary[];
  }>;
}
const MAX_CONTENT_SERIALIZED_BYTES = 8192;

const utf8 = (value: string, bytes: number) =>
  new TextDecoder().decode(Buffer.from(value).subarray(0, Math.max(0, bytes)), { stream: true });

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

function summarizeToolActivity(message: HarnessMessage): HarnessHandoffToolSummary | null {
  const activity = message.activity;
  if (!activity) return null;
  if (activity.kind === "tool")
    return {
      kind: "tool",
      label: activity.server ? `${activity.server}/${activity.name}` : activity.name,
      status: message.status,
    };
  if (activity.kind === "command")
    return { kind: "command", label: utf8(activity.command, 160), status: message.status };
  if (activity.kind === "files")
    return { kind: "files", label: utf8(activity.paths.slice(0, 4).join(", "), 160), status: message.status };
  return null;
}

function trimHandoffViewMetadata(
  view: HarnessHandoff["messages"][number],
  result: HarnessHandoff["messages"],
  maxBytes: number,
  baseBytes: number,
  serializedBytes: (selected: HarnessHandoff["messages"], isClipped: boolean) => number,
): boolean {
  let clipped = false;
  const metadataBudget = Math.min(maxBytes - 16, baseBytes + Math.max(128, Math.floor((maxBytes - baseBytes) / 2)));
  while (view.tools?.length && serializedBytes([view, ...result], true) > metadataBudget) {
    view.tools.pop();
    if (!view.tools.length) delete view.tools;
    clipped = true;
  }
  if (view.attachments.length && serializedBytes([view, ...result], true) > metadataBudget) {
    for (const attachment of view.attachments) {
      if (attachment.name.length > 64) {
        attachment.name = sliceCodeUnitsSafe(attachment.name, 64);
        clipped = true;
      }
    }
    while (view.attachments.length && serializedBytes([view, ...result], true) > metadataBudget) {
      view.attachments.pop();
      clipped = true;
    }
  }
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

export function handoffContext(
  events: readonly HarnessHistoryEvent[],
  input: {
    afterSeq: number;
    exclude: readonly string[];
    earlierHistoryOmitted: boolean;
    maxBytes?: number;
    maxMessages?: number;
  },
): HarnessHandoff {
  const maxBytes = Math.min(128 * 1024, Math.max(512, input.maxBytes ?? 32 * 1024)),
    maxMessages = Math.min(64, input.maxMessages ?? 16);
  const messages = new Map<string, HarnessMessage>();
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
          model: null,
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
  // Pair tool execution summaries back onto their owning assistant run so handoff preserves role/tool context.
  const toolsByRun = new Map<string, HarnessHandoffToolSummary[]>();
  for (const message of messages.values()) {
    if (
      message.role !== "tool" ||
      !message.runId ||
      message.seq <= input.afterSeq ||
      input.exclude.includes(message.id)
    )
      continue;
    const summary = summarizeToolActivity(message);
    if (!summary) continue;
    const list = toolsByRun.get(message.runId) ?? [];
    if (list.length < 8) list.push(summary);
    toolsByRun.set(message.runId, list);
  }
  const eligible = [...messages.values()]
    .map((message) => ({ ...message, text: visibleHarnessText(message.text) }))
    .filter(
      (message) =>
        message.seq > input.afterSeq &&
        !input.exclude.includes(message.id) &&
        !!message.text &&
        message.role !== "tool",
    );
  const throughSeq = events.at(-1)?.seq ?? input.afterSeq;
  const buildHandoff = (selected: HarnessHandoff["messages"], isClipped: boolean): HarnessHandoff => ({
    schema: 1,
    afterSeq: input.afterSeq,
    throughSeq,
    earlierHistoryOmitted: input.earlierHistoryOmitted || eligible.length > selected.length,
    clipped: isClipped,
    messages: selected,
  });
  const serializedBytes = (selected: HarnessHandoff["messages"], isClipped: boolean) =>
    Buffer.byteLength(JSON.stringify(buildHandoff(selected, isClipped)));

  const result: HarnessHandoff["messages"] = [];
  let clipped = false;
  for (const message of eligible.toReversed()) {
    if (result.length >= maxMessages) {
      clipped = true;
      break;
    }
    const baseBytes = serializedBytes(result, clipped);
    if (baseBytes >= maxBytes) {
      clipped = true;
      break;
    }
    const pairedTools = message.role === "assistant" && message.runId ? toolsByRun.get(message.runId) : undefined;
    const view: HarnessHandoff["messages"][number] = {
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
    if (trimHandoffViewMetadata(view, result, maxBytes, baseBytes, serializedBytes)) clipped = true;
    const fullFits =
      Buffer.byteLength(JSON.stringify(message.text)) <= MAX_CONTENT_SERIALIZED_BYTES &&
      serializedBytes([{ ...view, content: message.text }, ...result], clipped) <= maxBytes;
    if (fullFits) {
      view.content = message.text;
    } else {
      view.content = fitSerializedContent(
        message.text,
        (candidate) =>
          Buffer.byteLength(JSON.stringify(candidate)) <= MAX_CONTENT_SERIALIZED_BYTES &&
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
  return buildHandoff(result, clipped);
}
