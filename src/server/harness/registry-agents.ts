import { HarnessError, type HarnessRuntime, type HarnessStatus } from "../../shared/harness/contracts.js";
import type { HarnessAgent, HarnessAgentFactory, HarnessAgentInfo, HarnessNativeSession } from "./ports.js";

export type RuntimeHealthErrorCode =
  "authentication" | "unavailable" | "timeout" | "invalidProtocol" | "deliveryUncertain";

export interface RuntimeObservation {
  revision: number;
  generation: number;
  info?: HarnessAgentInfo;
  lastVerifiedAt?: number;
  lastFailedAt?: number;
  error?: RuntimeHealthErrorCode;
}

export interface RuntimeObservationToken {
  readonly id: string;
  readonly revision: number;
  readonly generation: number;
}

export const DEFAULT_RUNTIME_STALE_AFTER_MS = 5 * 60_000;

const runtimeHealthErrors = new Set<string>([
  "authentication",
  "unavailable",
  "timeout",
  "invalidProtocol",
  "deliveryUncertain",
]);

/** Only runtime-level transport/auth failures degrade runtime health; task rejections stay scoped to the turn. */
export function classifyRuntimeHealthError(error: unknown): RuntimeHealthErrorCode | null {
  if (error instanceof HarnessError) {
    return runtimeHealthErrors.has(error.code) ? (error.code as RuntimeHealthErrorCode) : null;
  }
  return "unavailable";
}

function isRuntimeObservation(value: RuntimeObservation | HarnessAgentInfo): value is RuntimeObservation {
  return "revision" in value && "generation" in value;
}

export class RuntimeObservations {
  private readonly runtimes = new Map<string, RuntimeObservation>();
  private nextGeneration = 0;

  constructor(
    private readonly now: () => number = Date.now,
    readonly staleAfterMs = DEFAULT_RUNTIME_STALE_AFTER_MS,
  ) {}

  begin(id: string, revision: number): RuntimeObservationToken {
    return { id, revision, generation: ++this.nextGeneration };
  }

  read(id: string, revision: number): RuntimeObservation | undefined {
    const observation = this.runtimes.get(id);
    return observation?.revision === revision ? observation : undefined;
  }

  status(observation: RuntimeObservation | undefined, hasProfile: boolean): HarnessStatus {
    if (!hasProfile) return "unavailable";
    if (observation?.error) return observation.error === "authentication" ? "authentication" : "unavailable";
    if (!observation?.info) return "unknown";
    if (observation.lastVerifiedAt !== undefined && this.now() - observation.lastVerifiedAt < this.staleAfterMs)
      return "ready";
    return "stale";
  }

  configured(id: string, revision: number, carried?: RuntimeObservation | HarnessAgentInfo): void {
    // Carry only capabilities captured before revision changes. A newer native result wins.
    const current = this.runtimes.get(id);
    if (current && revision <= current.revision) return;
    const generation = ++this.nextGeneration;
    if (!carried) {
      this.runtimes.set(id, { revision, generation });
      return;
    }
    if (isRuntimeObservation(carried)) {
      this.runtimes.set(id, {
        revision,
        generation,
        ...(carried.info ? { info: structuredClone(carried.info) } : {}),
        ...(!carried.error && carried.lastVerifiedAt !== undefined ? { lastVerifiedAt: carried.lastVerifiedAt } : {}),
      });
      return;
    }
    this.runtimes.set(id, { revision, generation, info: structuredClone(carried) });
  }

  invalidate(id: string, revision: number): void {
    const current = this.read(id, revision);
    if (!current) return;
    this.runtimes.set(id, {
      ...current,
      generation: ++this.nextGeneration,
      lastVerifiedAt: undefined,
      error: undefined,
    });
  }

  clearFailure(id: string, revision: number): void {
    const current = this.read(id, revision);
    if (!current) return;
    this.runtimes.set(id, {
      ...current,
      generation: ++this.nextGeneration,
      error: undefined,
    });
  }

  initialized(runtime: HarnessRuntime, info: HarnessAgentInfo, token?: RuntimeObservationToken): void {
    const existing = this.read(runtime.id, runtime.revision);
    if (info.catalogPhase === "initialize") {
      this.update(runtime.id, runtime.revision, token, {
        info: structuredClone(info),
        lastVerifiedAt: this.now(),
        error: undefined,
      });
    } else if (existing?.info) {
      this.update(runtime.id, runtime.revision, token, {
        lastVerifiedAt: this.now(),
        error: undefined,
      });
    }
  }

  opened(
    runtime: HarnessRuntime,
    info: HarnessAgentInfo,
    discoverModels: boolean,
    token?: RuntimeObservationToken,
  ): void {
    const verifiedAt = this.now();
    // A live ACP session can report just its selected model. Preserve the full probed catalog.
    if (info.catalogPhase !== "probe" || discoverModels || !this.read(runtime.id, runtime.revision)?.info) {
      this.update(runtime.id, runtime.revision, token, {
        info: structuredClone(info),
        lastVerifiedAt: verifiedAt,
        error: undefined,
      });
    } else {
      this.update(runtime.id, runtime.revision, token, {
        lastVerifiedAt: verifiedAt,
        error: undefined,
      });
    }
  }

  verified(runtime: Pick<HarnessRuntime, "id" | "revision">, token?: RuntimeObservationToken): void {
    this.update(runtime.id, runtime.revision, token, {
      lastVerifiedAt: this.now(),
      error: undefined,
    });
  }

  failed(runtime: HarnessRuntime, error: unknown, token?: RuntimeObservationToken): void {
    const code = classifyRuntimeHealthError(error);
    if (!code) return;
    this.update(runtime.id, runtime.revision, token, {
      error: code,
      lastFailedAt: this.now(),
    });
  }

  private update(
    id: string,
    revision: number,
    token: RuntimeObservationToken | undefined,
    patch: Omit<RuntimeObservation, "revision" | "generation">,
  ): void {
    const current = this.runtimes.get(id);
    if (current && current.revision > revision) return;
    if (token && current && current.revision === revision && token.generation < current.generation) return;
    const generation = token ? Math.max(token.generation, current?.generation ?? 0) : ++this.nextGeneration;
    this.runtimes.set(id, { ...this.read(id, revision), revision, generation, ...patch });
  }
}

export async function openRegistryAgent(
  observations: RuntimeObservations,
  factory: HarnessAgentFactory,
  runtime: HarnessRuntime,
  scope: Parameters<HarnessAgentFactory["create"]>[1],
): Promise<HarnessAgent> {
  const openToken = observations.begin(runtime.id, runtime.revision);
  try {
    const agent = await factory.create(runtime, scope);
    let info: HarnessAgentInfo;
    try {
      info = await agent.initialize();
      observations.initialized(runtime, info, openToken);
    } catch (error) {
      await agent.close().catch(() => {});
      throw error;
    }
    let lastToken = openToken;
    const nextToken = () => {
      lastToken = observations.begin(runtime.id, runtime.revision);
      return lastToken;
    };
    const open = async (work: () => Promise<HarnessNativeSession>, discoverModels = false) => {
      const token = nextToken();
      try {
        const session = await work();
        observations.opened(runtime, session.info ?? info, discoverModels, token);
        return session;
      } catch (error) {
        observations.failed(runtime, error, token);
        throw error;
      }
    };
    const observe = async <T>(work: () => Promise<T>, verifyOnSuccess: boolean, token = nextToken()) => {
      try {
        const result = await work();
        if (verifyOnSuccess) observations.verified(runtime, token);
        return result;
      } catch (error) {
        observations.failed(runtime, error, token);
        throw error;
      }
    };
    return {
      initialize: async () => info,
      create: (cwd, options) => open(() => agent.create(cwd, options), options?.discoverModels),
      load: (nativeId, cwd, options) => open(() => agent.load(nativeId, cwd, options)),
      prompt: (session, input, emit) => observe(() => agent.prompt(session, input, emit), true),
      steering: agent.steering,
      cancel: (session) => observe(() => agent.cancel(session), true),
      respondPermission: (permissionId, optionId) =>
        observe(() => agent.respondPermission(permissionId, optionId), false),
      // Closing an older connection must stay fenced behind newer probes or operations.
      close: () => observe(() => agent.close(), false, lastToken),
    };
  } catch (error) {
    observations.failed(runtime, error, openToken);
    throw error;
  }
}
