export type Modality = "text" | "file" | "image" | "audio" | "video";
export interface ModelCapabilities {
  readonly input: readonly Modality[];
  readonly output: readonly Modality[];
  readonly tools: boolean;
  readonly reasoning: boolean;
  readonly thinking: boolean;
  readonly structured: boolean;
  readonly stream: boolean;
  readonly cache: boolean;
  readonly usage: boolean;
  readonly contextTokens?: number;
}
export function modelCapabilities(spec: Partial<ModelCapabilities> = {}): ModelCapabilities {
  const context = spec.contextTokens;
  if (context !== undefined && (!Number.isSafeInteger(context) || context <= 0)) throw Error("modelContext");
  return Object.freeze({
    input: Object.freeze([...new Set(spec.input ?? [])]),
    output: Object.freeze([...new Set(spec.output ?? [])]),
    tools: spec.tools === true,
    reasoning: spec.reasoning === true,
    thinking: spec.thinking === true,
    structured: spec.structured === true,
    stream: spec.stream === true,
    cache: spec.cache === true,
    usage: spec.usage === true,
    ...(context !== undefined ? { contextTokens: context } : {}),
  });
}
export function supportsMedia(model: ModelCapabilities, input: readonly Modality[], output: readonly Modality[]) {
  return input.every((kind) => model.input.includes(kind)) && output.every((kind) => model.output.includes(kind));
}
