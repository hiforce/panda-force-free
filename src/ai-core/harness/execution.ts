import { supportsMedia, type ModelCapabilities, type Modality } from "./model/capabilities.js";

export type ExecutionStatus = "denied" | "cancelled" | "failed" | "complete" | "exhausted" | "uncertain";
export type ExecutionTrace = {
  step: number;
  attempt: number;
  phase: "admit" | "execute" | "restore" | "end";
  status?: ExecutionStatus;
};
export type ToolResult<T> = { status: "complete"; value: T } | { status: Exclude<ExecutionStatus, "complete"> };
export interface Extension<I, O> {
  readonly name: string;
  readonly kind: "tool" | "skill";
  readonly input: readonly Modality[];
  readonly output: readonly Modality[];
  readonly mode: "read" | "write";
  approve?(input: I): Promise<boolean>;
  execute(input: I, signal: AbortSignal, key: string): Promise<O>;
}
export interface ExecutionJournal<O> {
  // Atomic claim. A key binds principal, task revision, extension and canonical input at the host.
  claim(key: string): Promise<{ state: "claimed" | "busy" } | { state: "complete"; value: O }>;
  complete(key: string, value: O): Promise<void>;
}
export interface ExecutionOptions<I, O> {
  key: string;
  step: number;
  maxSteps: number;
  retries: number;
  signal: AbortSignal;
  capabilities: ModelCapabilities;
  authorize(extension: Extension<I, O>, input: I): Promise<boolean>;
  journal?: ExecutionJournal<O>;
  retryable?(error: unknown): boolean;
  trace?(event: ExecutionTrace): void;
}
export function extensionRegistry<I, O>(extensions: readonly Extension<I, O>[]) {
  const registry = new Map<string, Extension<I, O>>();
  for (const ext of extensions) {
    if (!["read", "write"].includes(ext.mode) || !ext.name.trim() || registry.has(ext.name))
      throw Error("extensionName");
    registry.set(
      ext.name,
      Object.freeze({
        ...ext,
        input: Object.freeze([...ext.input]),
        output: Object.freeze([...ext.output]),
        execute: ext.execute.bind(ext),
        approve: ext.approve?.bind(ext),
      }),
    );
  }
  return async (name: string, input: I, options: ExecutionOptions<I, O>): Promise<ToolResult<O>> => {
    const ext = registry.get(name);
    if (!ext || !options.capabilities.tools || !supportsMedia(options.capabilities, ext.input, ext.output))
      return { status: "denied" };
    return executeExtension(ext, input, options);
  };
}
async function executeExtension<I, O>(
  ext: Extension<I, O>,
  input: I,
  o: ExecutionOptions<I, O>,
): Promise<ToolResult<O>> {
  const { key, signal, step, maxSteps, retries, journal } = o;
  let attempt = 0;
  const trace = (phase: ExecutionTrace["phase"], status?: ExecutionStatus) =>
    o.trace?.({ step, attempt, phase, status });
  function end(result: ToolResult<O>) {
    trace("end", result.status);
    return result;
  }
  const exhausted = () =>
    !key.trim() ||
    ![step, maxSteps, retries].every(Number.isSafeInteger) ||
    step < 0 ||
    step >= maxSteps ||
    retries < 0 ||
    retries > 2;
  if (exhausted()) return end({ status: "exhausted" });
  async function admit(): Promise<ToolResult<O> | undefined> {
    trace("admit");
    if (signal.aborted) return end({ status: "cancelled" });
    if (!(await o.authorize(ext, input)) || (ext.approve && !(await ext.approve(input))))
      return end({ status: "denied" });
    if (ext.mode === "write" && !journal) return end({ status: "denied" });
    if (signal.aborted) return end({ status: "cancelled" });
    if (journal) {
      const prior = await journal.claim(key);
      if (prior.state === "busy") return end({ status: "uncertain" });
      if (prior.state === "complete") {
        trace("restore");
        if (!(await o.authorize(ext, input))) return end({ status: "denied" });
        return end(signal.aborted ? { status: "cancelled" } : { status: "complete", value: prior.value });
      }
    }
  }
  async function deliver(value: O): Promise<ToolResult<O>> {
    try {
      await journal?.complete(key, value);
    } catch {
      return end({ status: "uncertain" });
    }
    if (signal.aborted) return end({ status: "cancelled" });
    if (!(await o.authorize(ext, input))) return end({ status: "denied" });
    return end(signal.aborted ? { status: "cancelled" } : { status: "complete", value });
  }
  const prior = await admit();
  if (prior) return prior;
  for (;;) {
    if (!(await o.authorize(ext, input))) return end({ status: "denied" });
    if (signal.aborted) return end({ status: "cancelled" });
    trace("execute");
    let value: O;
    try {
      value = await ext.execute(input, signal, key);
    } catch (error) {
      if (ext.mode === "write") return end({ status: "uncertain" });
      if (signal.aborted) return end({ status: "cancelled" });
      if (attempt >= retries || !o.retryable?.(error)) return end({ status: "failed" });
      attempt++;
      continue;
    }
    return deliver(value);
  }
}
