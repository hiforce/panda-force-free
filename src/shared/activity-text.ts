import { isRecord } from "./records.js";

export function activityText(value: unknown): string {
  if (typeof value === "string") return value;
  if (Array.isArray(value)) return value.map(activityText).filter(Boolean).join("\n");
  if (
    isRecord(value) &&
    typeof value.text === "string" &&
    (!value.type || value.type === "text" || value.type === "summary_text" || value.type === "reasoning_text")
  )
    return value.text;
  return "";
}

interface ReasoningContent {
  type: string;
  summary?: unknown;
  content?: unknown;
}
export function mergeReasoningItem<T extends ReasoningContent>(previous: T | undefined, next: T): T {
  if (next.type !== "reasoning" || previous?.type !== "reasoning") return next;
  const result = { ...previous, ...next };
  if (!activityText(next.summary).trim() && activityText(previous.summary).trim()) result.summary = previous.summary;
  if (!activityText(next.content).trim() && activityText(previous.content).trim()) result.content = previous.content;
  return result;
}
