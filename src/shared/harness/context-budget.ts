import {
  resolveContextBudget as resolveBudget,
  type ContextBudgetInput as CoreBudgetInput,
} from "../../ai-core/browser.js";
import type { TokenUsage } from "../engine/types.js";
import type { HarnessModel } from "./contracts.js";

export {
  CONSERVATIVE_CONTEXT_TOKENS,
  DEFAULT_MAX_PROMPT_BYTES,
  DEFAULT_IMAGE_TOKENS,
  MAX_IMAGE_TOKENS,
  utf8ByteLength,
  estimateTextTokens,
  estimateVisualTokens,
  evaluatePromptBudget,
  type ContextBudgetSource,
  type HarnessModelContextPolicy,
  type HarnessContextPolicy,
  type ContextOccupancyObservation,
  type StoredContextObservation,
  type ContextSessionIdentity,
  type VisualBudgetInput,
  type ModelContextBudget,
  type PromptBudgetEvaluation,
} from "../../ai-core/browser.js";

export const QWEN_CONNECTED_MAX_OUTPUT_TOKENS = 16_384;

/** Preserve the public input types for existing harness clients. */
export interface ContextBudgetInput extends CoreBudgetInput {
  model?: Pick<HarnessModel, "contextTokens" | "maxOutputTokens"> & { id?: string };
  tokenUsage?: TokenUsage;
}

export function resolveContextBudget(input: ContextBudgetInput = {}) {
  const { model, tokenUsage } = input;
  const last = tokenUsage?.last;
  return resolveBudget({
    model: model && { id: model.id, contextTokens: model.contextTokens, maxOutputTokens: model.maxOutputTokens },
    configuredContextTokens: input.configuredContextTokens,
    configuredMaxOutputTokens: input.configuredMaxOutputTokens,
    maxPromptBytes: input.maxPromptBytes,
    contextPolicy: input.contextPolicy,
    contextObservation: input.contextObservation,
    identity: input.identity,
    sameNativeSession: input.sameNativeSession,
    tokenUsage: tokenUsage && {
      modelContextWindow: tokenUsage.modelContextWindow,
      last: last && { totalTokens: last.totalTokens, inputTokens: last.inputTokens, outputTokens: last.outputTokens },
    },
  });
}
