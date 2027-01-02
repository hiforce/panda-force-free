/** Legacy last-request footprint only. Never charge for a context estimate or observation. */
export interface ContextUsage {
  modelContextWindow?: number;
  last?: { totalTokens?: number; inputTokens?: number; outputTokens?: number };
}

/** A final provider receipt is distinct from both resident context and prompt estimates. */
export interface ProviderUsageReceipt {
  readonly source: "provider";
  readonly requestId: string;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cachedInputTokens?: number;
  readonly reasoningOutputTokens?: number;
  readonly cacheWriteInputTokens?: number;
}
