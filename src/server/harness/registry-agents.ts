import { HarnessError, type HarnessRuntime } from "../../shared/harness/contracts.js";
import type { HarnessAgent, HarnessAgentFactory, HarnessAgentInfo, HarnessNativeSession } from "./ports.js";

interface RuntimeObservation {
  revision: number;
  info?: HarnessAgentInfo;
  error?: "authentication" | "unavailable";
}

export class RuntimeObservations {
  private readonly runtimes = new Map<string, RuntimeObservation>();

  read(id: string, revision: number): RuntimeObservation | undefined {
    const observation = this.runtimes.get(id);
    return observation?.revision === revision ? observation : undefined;
  }

  configured(id: string, revision: number, info?: HarnessAgentInfo): void {
    // Carry only capabilities captured before revision changes. A newer native result wins.
    const current = this.runtimes.get(id);
    if (!current || revision > current.revision) this.runtimes.set(id, { revision, info });
  }

  clearFailure(id: string, revision: number): void {
    this.update(id, revision, { error: undefined });
  }

  initialized(runtime: HarnessRuntime, info: HarnessAgentInfo): void {
    if (runtime.kind === "codex") this.update(runtime.id, runtime.revision, { info });
  }

  opened(runtime: HarnessRuntime, info: HarnessAgentInfo, discoverModels: boolean): void {
    const usesAcpSession =
      runtime.kind === "claude-code" ||
      runtime.kind === "antigravity" ||
      runtime.kind === "minimax-code" ||
      runtime.kind === "qwen-code";
    // A live ACP session can report just its selected model. Preserve the full probed catalog.
    if (!usesAcpSession || discoverModels || !this.read(runtime.id, runtime.revision)?.info)
      this.update(runtime.id, runtime.revision, { info: structuredClone(info), error: undefined });
    else this.clearFailure(runtime.id, runtime.revision);
  }

  failed(runtime: HarnessRuntime, error: unknown): void {
    this.update(runtime.id, runtime.revision, {
      error: error instanceof HarnessError && error.code === "authentication" ? "authentication" : "unavailable",
    });
  }

  private update(id: string, revision: number, patch: Omit<RuntimeObservation, "revision">): void {
    const current = this.runtimes.get(id);
    if (current && current.revision > revision) return;
    this.runtimes.set(id, { ...this.read(id, revision), revision, ...patch });
  }
}

export async function openRegistryAgent(
  observations: RuntimeObservations,
  factory: HarnessAgentFactory,
  runtime: HarnessRuntime,
  scope: Parameters<HarnessAgentFactory["create"]>[1],
): Promise<HarnessAgent> {
  try {
    const agent = await factory.create(runtime, scope);
    let info: HarnessAgentInfo;
    try {
      info = await agent.initialize();
      observations.initialized(runtime, info);
    } catch (error) {
      await agent.close();
      throw error;
    }
    const open = async (work: () => Promise<HarnessNativeSession>, discoverModels = false) => {
      try {
        const session = await work();
        observations.opened(runtime, session.info ?? info, discoverModels);
        return session;
      } catch (error) {
        if (!(error instanceof HarnessError && error.code === "capabilityUnavailable"))
          observations.failed(runtime, error);
        throw error;
      }
    };
    return {
      initialize: async () => info,
      create: (cwd, options) => open(() => agent.create(cwd, options), options?.discoverModels),
      load: (nativeId, cwd, options) => open(() => agent.load(nativeId, cwd, options)),
      prompt: (session, input, emit) => agent.prompt(session, input, emit),
      steering: agent.steering,
      cancel: (session) => agent.cancel(session),
      respondPermission: (permissionId, optionId) => agent.respondPermission(permissionId, optionId),
      close: () => agent.close(),
    };
  } catch (error) {
    observations.failed(runtime, error);
    throw error;
  }
}
