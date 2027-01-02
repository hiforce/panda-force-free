import { record } from "./receipt.js";

export function responseText(result: Record<string, unknown>, emit: (text: string) => void) {
  if (!Array.isArray(result.output)) return;
  for (const item of result.output) {
    const message = record(item);
    if (message.type !== "message" || message.role !== "assistant" || message.status !== "completed") continue;
    if (!Array.isArray(message.content)) continue;
    for (const part of message.content) {
      const field = record(part);
      if (field.type === "output_text" && typeof field.text === "string") emit(field.text);
    }
  }
}
