import type { DataView } from "../data-view.js";
import { isRecord } from "../records.js";
import type { EngineQuestion } from "./questions.js";
import type { EngineItem } from "./types.js";

// These tools receive answers through later chat messages, not native approval RPCs.
export function readAsyncQuestions(item: unknown): EngineQuestion[] | null {
  if (!isRecord(item)) return null;
  const native = item.type === "agentMessage" && item.delivery === "async" && Array.isArray(item.questions);
  if (!native && item.type !== "mcpToolCall" && item.type !== "dynamicToolCall") return null;
  const tool = isRecord(item.function) ? item.function : null;
  const name = item.tool || item.name || tool?.name;
  if (!native && (typeof name !== "string" || !/(?:^|[./_])request_user_input(?:_async)?$/.test(name))) return null;
  let input: unknown = native ? { questions: item.questions } : (item.arguments ?? item.input ?? tool?.arguments);
  if (typeof input === "string") {
    if (input.length > 1024 * 1024) return null;
    try {
      input = JSON.parse(input);
    } catch {
      return null;
    }
  }
  if (!isRecord(input) || !Array.isArray(input.questions) || !input.questions.length || input.questions.length > 30)
    return null;
  const rawQuestions: readonly unknown[] = input.questions;
  const questions: EngineQuestion[] = [];
  for (const [index, raw] of rawQuestions.entries()) {
    if (!isRecord(raw) || (raw.options !== undefined && !Array.isArray(raw.options))) return null;
    const question = raw.title || raw.question;
    if (typeof question !== "string" || !question) return null;
    const rawOptions: readonly unknown[] = raw.options ?? [];
    const options: NonNullable<EngineQuestion["options"]> = [];
    for (const option of rawOptions) {
      if (typeof option === "string") options.push({ label: option });
      else if (isRecord(option) && typeof option.label === "string")
        options.push({
          label: option.label,
          ...(typeof option.description === "string" ? { description: option.description } : {}),
        });
      else return null;
    }
    questions.push({
      id: String(index),
      header: typeof raw.header === "string" ? raw.header : "",
      question,
      isOther: true,
      isSecret: raw.isSecret === true,
      options,
    });
  }
  return questions;
}

export function isAsyncQuestionReply(item: unknown) {
  return (
    isRecord(item) &&
    item.type === "userMessage" &&
    Array.isArray(item.content) &&
    item.content.some(
      (part: unknown) =>
        isRecord(part) &&
        ((typeof part.text === "string" && Boolean(part.text.trim())) ||
          (typeof part.type === "string" &&
            ["image", "localImage", "inputImage", "input_image"].includes(part.type) &&
            Boolean(part.url || part.path || part.image_url))),
    )
  );
}

/** A later real user message supersedes optional host questions, never engine approvals. */
export function retireAnsweredAsyncQuestions<Turn extends { items?: readonly DataView<EngineItem>[] }>(
  turns: readonly Turn[],
) {
  const result = turns.map((turn) =>
    turn.items
      ? (turn as Turn & { items: readonly DataView<EngineItem>[] })
      : { ...turn, items: [] as DataView<EngineItem>[] },
  );
  const pending: { turnIndex: number; index: number }[] = [];
  const copies = new Map<number, DataView<EngineItem>[]>();
  for (const [turnIndex, turn] of result.entries()) {
    for (const [index, item] of turn.items.entries()) {
      if (isAsyncQuestionReply(item)) {
        for (const question of pending) {
          const position = question.turnIndex;
          let items = copies.get(position);
          if (!items) {
            items = [...result[position].items];
            copies.set(position, items);
            result[position] = { ...result[position], items };
          }
          items[question.index] = { ...items[question.index], questionState: "earlier" };
        }
        pending.length = 0;
      } else if (item.questionState !== "earlier" && readAsyncQuestions(item)) pending.push({ turnIndex, index });
    }
  }
  return result;
}
