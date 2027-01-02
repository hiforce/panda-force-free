import type { ProviderUsageReceipt } from "../../usage/contracts.js";
export function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw Error("invalidModelEvent");
  return value as Record<string, unknown>;
}
function tokens(value: unknown, limit = 1_000_000_000) {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0 || value > limit)
    throw Error("invalidModelUsage");
  return value;
}
export function usageReceipt(requestId: string, value: unknown, chat: boolean): ProviderUsageReceipt {
  const u = record(value);
  const inputTokens = tokens(chat ? u.prompt_tokens : u.input_tokens);
  const outputTokens = tokens(chat ? u.completion_tokens : u.output_tokens);
  const input = record((chat ? u.prompt_tokens_details : u.input_tokens_details) ?? {});
  const output = record((chat ? u.completion_tokens_details : u.output_tokens_details) ?? {});
  return {
    source: "provider",
    requestId,
    inputTokens,
    outputTokens,
    ...(input.cached_tokens != null ? { cachedInputTokens: tokens(input.cached_tokens, inputTokens) } : {}),
    ...(output.reasoning_tokens != null ? { reasoningOutputTokens: tokens(output.reasoning_tokens) } : {}),
  };
}
