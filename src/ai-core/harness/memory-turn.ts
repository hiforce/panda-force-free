import { lookupLimit, turnProtocol } from "./dialogue-plan.js";
import { extensionRegistry, type ExecutionTrace } from "./execution.js";
import { modelCapabilities } from "./model/capabilities.js";
import type { AgentEvent } from "./events.js";

type Emit<A, K extends string> = (event: AgentEvent<A, K>) => Promise<void>;
// Only an exact, turn-specific control line can trigger a read. Never buffer a normal answer.
function controlLine<A, K extends string>(marker: string, emit: Emit<A, K>) {
  let pending = "",
    ordinary = false;
  let first: Extract<AgentEvent<A, K>, { type: "text" }> | undefined;
  return {
    async event(event: AgentEvent<A, K>) {
      if (ordinary || event.type !== "text") return emit(event);
      first ??= event;
      pending += event.text;
      const text = pending.trimStart();
      if (marker.startsWith(text) || text.startsWith(marker)) {
        if (pending.length > turnProtocol.controlUnits) throw new Error("Memory control line too long");
        return;
      }
      ordinary = true;
      await emit({ ...first, text: pending });
      pending = "";
    },
    async finish() {
      const text = pending.trim();
      if (text.startsWith(marker)) return text.slice(marker.length);
      if (first && pending) await emit({ ...first, text: pending });
      return undefined;
    },
  };
}

/** The adapter supplies a per-turn marker and reauthorizes each lookup and dispatch. */
interface MemoryTurnPort<I, U, A, K extends string, R> {
  input: I;
  marker: string;
  maxLookups?: number;
  trace?(event: ExecutionTrace): void;
  signal?: AbortSignal;
  emit: Emit<A, K>;
  stopped(): boolean;
  prompt(input: I, emit: Emit<A, K>): Promise<R>;
  mergeUsage(previous: U | undefined, next: U): U;
  limitMessage: string;
  toolName: string;
  newId(): string;
  lookup(request: unknown): Promise<string>;
  continuation(data: string, last: boolean): I;
}
export async function runMemoryTurn<
  I,
  U,
  A,
  K extends string,
  R extends { stopReason: "complete" | "cancelled"; usage?: U },
>(port: MemoryTurnPort<I, U, A, K, R>): Promise<R | { stopReason: "cancelled"; usage?: U }> {
  const { marker, emit } = port;
  const signal = port.signal ?? new AbortController().signal;
  const stopped = () => signal.aborted || port.stopped();
  const invoke = extensionRegistry<unknown, string>([
    {
      name: port.toolName,
      kind: "tool",
      mode: "read",
      input: [],
      output: [],
      execute: (request) => port.lookup(request),
    },
  ]);
  if (!validMarker(marker)) throw new Error("Missing memory marker");
  const limit = lookupLimit(port.maxLookups);
  let next = port.input;
  let usage: U | undefined;
  async function perform(request: string, attempt: number) {
    const id = port.newId();
    const tool = { type: "tool" as const, id, name: port.toolName };
    await emit({ ...tool, status: "running" });
    const read = await readControl(
      request,
      async (value) => {
        const r = await invoke(port.toolName, value, {
          key: id,
          step: attempt,
          maxSteps: limit,
          retries: 0,
          capabilities: modelCapabilities({ tools: true }),
          signal,
          authorize: async () => !stopped(),
          trace: port.trace,
        });
        if (r.status !== "complete") throw Error("lookupUnavailable");
        return r.value;
      },
      stopped,
    );
    const cancelled = stopped();
    await emit({ ...tool, status: cancelled || read.failed ? "error" : "complete" });
    if (cancelled || stopped() || read.invalid) return undefined;
    return read;
  }
  for (let attempt = 0; ; attempt++) {
    if (stopped()) return { stopReason: "cancelled", usage };
    const line = controlLine<A, K>(marker, async (event) => {
      if (!stopped()) await emit(event);
    });
    const result = await port.prompt(next, line.event);
    if (result.usage !== undefined) usage = port.mergeUsage(usage, result.usage);
    if (result.stopReason === "cancelled" || stopped()) return { stopReason: "cancelled", usage };
    const request = await line.finish();
    if (stopped()) return { stopReason: "cancelled", usage };
    if (request === undefined) return { ...result, usage };
    if (attempt >= limit) {
      await emit({ type: "text", text: port.limitMessage });
      return stopped() ? { stopReason: "cancelled", usage } : { ...result, usage };
    }
    const read = await perform(request, attempt);
    if (!read) return { stopReason: "cancelled", usage };
    next = port.continuation(read.data, attempt + 1 === limit);
  }
}
async function readControl(raw: string, lookup: (value: unknown) => Promise<string>, stopped: () => boolean) {
  const failure = { failed: true, data: '{"error":"Memory lookup unavailable"}', invalid: false };
  let request: unknown;
  try {
    request = JSON.parse(raw);
  } catch {
    return { ...failure, invalid: true };
  }
  if (!request || typeof request !== "object" || Array.isArray(request) || stopped())
    return { ...failure, invalid: true };
  try {
    const data = await lookup(request);
    if (!data.trimStart().startsWith("{")) return { data, invalid: false, failed: false };
    const decoded: unknown = JSON.parse(data);
    if (!decoded || typeof decoded !== "object") return failure;
    return { data, invalid: false, failed: Object.hasOwn(decoded, "error") };
  } catch {
    return failure;
  }
}
function validMarker(marker: string) {
  return marker.trim() && marker.length <= turnProtocol.markerUnits;
}
