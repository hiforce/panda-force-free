import { utf8ByteLength } from "../internal/utf8.js";
import type { ContextUsage } from "../usage/contracts.js";

export const CONSERVATIVE_CONTEXT_TOKENS = 32_768;
export const DEFAULT_MAX_PROMPT_BYTES = 256 * 1024;
export const DEFAULT_IMAGE_TOKENS = 1024;
export const MAX_IMAGE_TOKENS = 2048;

export type ContextBudgetSource = "provider" | "usage" | "configured" | "conservative";

export interface HarnessModelContextPolicy {
  /** Optional server/runtime upper bound on context window tokens. */
  contextTokens?: number;
  /** Effective max output tokens requested on native calls. */
  maxOutputTokens?: number;
}

export interface HarnessContextPolicy extends HarnessModelContextPolicy {
  /** Optional per-model policy overrides keyed by native model ID. */
  byModel?: Readonly<Record<string, HarnessModelContextPolicy>>;
}

export interface ContextOccupancyObservation {
  /** Resident native context tokens from the latest model call (never cumulative turn billing). */
  occupiedTokens?: number;
  /** Native context window reported for this exact runtime, session, and model. */
  contextWindow?: number;
  /** True when the native session reported context compaction during the turn. */
  compacted?: boolean;
  /** "provider" when occupiedTokens comes from a reliable latest-request metric; otherwise "unknown". */
  source: "provider" | "unknown";
}

export interface StoredContextObservation extends ContextOccupancyObservation {
  runtimeId: string;
  nativeSessionId: string;
  model: string | null;
  updatedAt: number;
}

export interface ContextSessionIdentity {
  runtimeId: string;
  nativeSessionId: string;
  model: string | null;
}

export interface VisualBudgetInput {
  bytes?: number;
  base64?: string;
}

export interface ContextBudgetInput {
  model?: HarnessModelContextPolicy & { id?: string };
  /** Effective runtime/session context and output policy matching native requests. */
  contextPolicy?: HarnessContextPolicy;
  configuredContextTokens?: number;
  configuredMaxOutputTokens?: number;
  maxPromptBytes?: number;
  /** Provenance-tagged native context observation persisted on the active binding. */
  contextObservation?: StoredContextObservation;
  /** Identity of the active native session turn; required to accept contextObservation. */
  identity?: ContextSessionIdentity;
  /** Fallback legacy usage (consulted only for continuing sessions without provenance identity). */
  tokenUsage?: ContextUsage;
  sameNativeSession?: boolean;
}

export interface ModelContextBudget {
  source: ContextBudgetSource;
  contextTokens: number;
  outputReserveTokens: number;
  inputTokenBudget: number;
  sessionUsedTokens: number;
  /** Conservative reserve applied when continuing a native session whose resident occupancy is unknown. */
  unknownOccupancyReserveTokens: number;
  /** True for a fresh native session or matching provider occupancy; false when continuing without reliable occupancy. */
  occupancyKnown: boolean;
  availableInputTokens: number;
  maxPromptBytes: number;
  maxVisualTokens: number;
  handoffMaxBytes: number;
}

export interface PromptBudgetEvaluation {
  ok: boolean;
  reason?: "bytes" | "visual" | "tokens";
  promptBytes: number;
  textTokens: number;
  visualTokens: number;
  totalTokens: number;
}

function positiveInt(value: unknown): number | undefined {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : undefined;
}

function nonNegativeInt(value: unknown): number | undefined {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}

/** Conservative cross-script token estimate separating ASCII and non-ASCII text. */
export function estimateTextTokens(text: string): number {
  if (!text) return 0;
  let ascii = 0;
  let nonAscii = 0;
  for (let index = 0; index < text.length; index++) {
    if (text.charCodeAt(index) <= 0x7f) ascii++;
    else nonAscii++;
  }
  return Math.max(1, Math.ceil(ascii / 3.5 + nonAscii * 1.2));
}

export function estimateVisualTokens(images: readonly VisualBudgetInput[]): number {
  let total = 0;
  for (const image of images) {
    const bytes =
      typeof image.bytes === "number" && Number.isFinite(image.bytes) && image.bytes > 0
        ? image.bytes
        : typeof image.base64 === "string" && image.base64.length > 0
          ? Math.ceil((image.base64.length * 3) / 4)
          : 0;
    const cost = Math.min(MAX_IMAGE_TOKENS, Math.max(DEFAULT_IMAGE_TOKENS, Math.ceil(bytes / 256)));
    total += cost;
  }
  return total;
}

function matchesIdentity(
  observation: StoredContextObservation | undefined,
  identity: ContextSessionIdentity | undefined,
): observation is StoredContextObservation {
  if (!observation || !identity) return false;
  return (
    observation.runtimeId === identity.runtimeId &&
    observation.nativeSessionId === identity.nativeSessionId &&
    observation.model === identity.model
  );
}

function legacyLastFootprint(usage: ContextUsage | undefined): number | undefined {
  if (!usage?.last) return undefined;
  const total = nonNegativeInt(usage.last.totalTokens);
  if (total !== undefined) return total;
  const input = nonNegativeInt(usage.last.inputTokens);
  const output = nonNegativeInt(usage.last.outputTokens);
  if (input === undefined && output === undefined) return undefined;
  return (input ?? 0) + (output ?? 0);
}

function resolveWindow(
  input: ContextBudgetInput,
  modelPolicy: HarnessModelContextPolicy | undefined,
  matchedObservation: StoredContextObservation | undefined,
) {
  const sameNativeSession = input.sameNativeSession === true;
  const providerWindow = positiveInt(input.model?.contextTokens);
  // Never inherit an older session's or different model's context window.
  const usageWindow = sameNativeSession
    ? (positiveInt(matchedObservation?.contextWindow) ??
      (!input.identity && !input.contextObservation ? positiveInt(input.tokenUsage?.modelContextWindow) : undefined))
    : undefined;
  const configuredWindow = positiveInt(
    modelPolicy?.contextTokens ?? input.contextPolicy?.contextTokens ?? input.configuredContextTokens,
  );

  return selectWindow(providerWindow, usageWindow, configuredWindow);
}
function selectWindow(
  providerWindow: number | undefined,
  usageWindow: number | undefined,
  configuredWindow: number | undefined,
) {
  let source: ContextBudgetSource = "conservative";
  let contextTokens = CONSERVATIVE_CONTEXT_TOKENS;
  if (providerWindow !== undefined) {
    source = "provider";
    contextTokens = providerWindow;
  } else if (usageWindow !== undefined) {
    source = "usage";
    contextTokens = usageWindow;
  } else if (configuredWindow !== undefined) {
    source = "configured";
    contextTokens = configuredWindow;
  }
  // A validated smaller native session window tightens the catalog window; a larger one never inflates it.
  if (usageWindow !== undefined && usageWindow < contextTokens) {
    contextTokens = usageWindow;
    source = "usage";
  }
  if (configuredWindow !== undefined && configuredWindow < contextTokens) {
    contextTokens = configuredWindow;
    if (source === "conservative") source = "configured";
  }

  return { source, contextTokens };
}
function outputBudget(
  input: ContextBudgetInput,
  modelPolicy: HarnessModelContextPolicy | undefined,
  contextTokens: number,
) {
  const requestedMaxOutput = positiveInt(
    modelPolicy?.maxOutputTokens ?? input.contextPolicy?.maxOutputTokens ?? input.configuredMaxOutputTokens,
  );
  const modelMaxOutput = positiveInt(input.model?.maxOutputTokens);
  const minReserve = Math.min(256, Math.max(64, Math.floor(contextTokens * 0.25)));

  let outputReserveTokens: number;
  let inputTokenBudget: number;
  if (requestedMaxOutput !== undefined) {
    // Reserve the full effective output limit sent on native requests rather than shrinking below it.
    outputReserveTokens = requestedMaxOutput;
    inputTokenBudget = Math.max(0, contextTokens - outputReserveTokens);
  } else if (modelMaxOutput !== undefined) {
    const maxCapabilityReserve = Math.max(64, Math.floor(contextTokens * 0.4));
    outputReserveTokens = Math.min(maxCapabilityReserve, Math.max(minReserve, modelMaxOutput));
    inputTokenBudget = Math.max(128, contextTokens - outputReserveTokens);
  } else {
    outputReserveTokens = Math.min(4096, Math.max(minReserve, Math.floor(contextTokens * 0.25)));
    inputTokenBudget = Math.max(128, contextTokens - outputReserveTokens);
  }

  return { outputReserveTokens, inputTokenBudget };
}
function occupancy(
  input: ContextBudgetInput,
  matchedObservation: StoredContextObservation | undefined,
  inputTokenBudget: number,
) {
  const sameNativeSession = input.sameNativeSession === true;
  let occupancyKnown: boolean;
  let sessionUsedTokens = 0;
  let unknownOccupancyReserveTokens = 0;
  if (!sameNativeSession) {
    occupancyKnown = true;
  } else if (
    matchedObservation?.source === "provider" &&
    nonNegativeInt(matchedObservation.occupiedTokens) !== undefined
  ) {
    occupancyKnown = true;
    sessionUsedTokens = nonNegativeInt(matchedObservation.occupiedTokens)!;
  } else if (!input.identity && !input.contextObservation && legacyLastFootprint(input.tokenUsage) !== undefined) {
    occupancyKnown = true;
    sessionUsedTokens = legacyLastFootprint(input.tokenUsage)!;
  } else {
    // Continuing an existing native session without reliable resident occupancy cannot be treated as known-empty.
    occupancyKnown = false;
    unknownOccupancyReserveTokens = Math.floor(inputTokenBudget * 0.25);
  }

  return { sessionUsedTokens, unknownOccupancyReserveTokens, occupancyKnown };
}
/** Separates native model window, server ceiling, effective output limit, provenance-scoped occupancy, and visual budget. */
export function resolveContextBudget(input: ContextBudgetInput = {}): ModelContextBudget {
  const sameNativeSession = input.sameNativeSession === true;
  const matchedObservation =
    sameNativeSession && matchesIdentity(input.contextObservation, input.identity)
      ? input.contextObservation
      : undefined;
  const modelId = input.identity?.model ?? input.model?.id ?? null;
  const modelPolicy = modelId ? input.contextPolicy?.byModel?.[modelId] : undefined;

  const { source, contextTokens } = resolveWindow(input, modelPolicy, matchedObservation);
  const { outputReserveTokens, inputTokenBudget } = outputBudget(input, modelPolicy, contextTokens);
  const { sessionUsedTokens, unknownOccupancyReserveTokens, occupancyKnown } = occupancy(
    input,
    matchedObservation,
    inputTokenBudget,
  );
  const availableInputTokens = Math.max(0, inputTokenBudget - sessionUsedTokens - unknownOccupancyReserveTokens);
  const maxPromptBytes = Math.min(
    positiveInt(input.maxPromptBytes) ?? DEFAULT_MAX_PROMPT_BYTES,
    Math.max(1024, inputTokenBudget * 4),
  );
  const maxVisualTokens = Math.min(8192, Math.floor(availableInputTokens * 0.5));
  const handoffMaxBytes = Math.min(32 * 1024, Math.max(512, Math.floor(availableInputTokens * 1.5)));

  return {
    source,
    contextTokens,
    outputReserveTokens,
    inputTokenBudget,
    sessionUsedTokens,
    unknownOccupancyReserveTokens,
    occupancyKnown,
    availableInputTokens,
    maxPromptBytes,
    maxVisualTokens,
    handoffMaxBytes,
  };
}

export function evaluatePromptBudget(
  budget: ModelContextBudget,
  text: string,
  images: readonly VisualBudgetInput[] = [],
): PromptBudgetEvaluation {
  const promptBytes = utf8ByteLength(text);
  const textTokens = estimateTextTokens(text);
  const visualTokens = estimateVisualTokens(images);
  const totalTokens = textTokens + visualTokens;
  if (promptBytes > budget.maxPromptBytes) {
    return { ok: false, reason: "bytes", promptBytes, textTokens, visualTokens, totalTokens };
  }
  if (visualTokens > budget.maxVisualTokens) {
    return { ok: false, reason: "visual", promptBytes, textTokens, visualTokens, totalTokens };
  }
  if (totalTokens > budget.availableInputTokens) {
    return { ok: false, reason: "tokens", promptBytes, textTokens, visualTokens, totalTokens };
  }
  return { ok: true, promptBytes, textTokens, visualTokens, totalTokens };
}
