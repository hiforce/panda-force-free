import { chargeTarget } from "./guarded-agent.js";
import { HarnessError } from "../../shared/harness/contracts.js";
import type { ApplicationRuntimePort } from "../engines/application-tools/runtime-port.js";
import { createApplicationCatalog, type HarnessApplicationCatalogOptions } from "./application-catalog.js";
import { createApplicationEngine, type HarnessApplicationEngineOptions } from "./application-engine.js";

/** Resolve every application selection against the same installed runtime registry used by conversations. */
export function applicationRuntimes(
  options: HarnessApplicationCatalogOptions & HarnessApplicationEngineOptions,
): ApplicationRuntimePort {
  const { registry } = options;
  const catalog = createApplicationCatalog(options);
  const create = createApplicationEngine(options, catalog.resolve);
  const gate = registry.admission;
  return {
    ...catalog,
    hasCreationImage: () => registry.hasCreationImage(),
    async creationImage(owner, runtimeId) {
      const runtime = await registry.require(await options.principal(owner), runtimeId, "application");
      if (!registry.allowsApplication(runtime, "creation")) throw new HarnessError("capabilityUnavailable", 409);
      const plugin = registry.creationImage(runtime.profileId);
      if (!plugin) return undefined;
      return {
        provider: plugin.provider,
        maxReferences: plugin.maxReferences,
        maxReferenceBytes: plugin.maxReferenceBytes,
        ...(plugin.version ? { version: (model?: string) => plugin.version!(model) } : {}),
        async render(prompt, references, signal, model) {
          const active = await registry.require(await options.principal(owner), runtimeId, "application");
          if (active.profileId !== runtime.profileId || !registry.allowsApplication(active, "creation"))
            throw new HarnessError("capabilityUnavailable", 409);
          const render = (s: AbortSignal) => plugin.render(prompt, references, s, model);
          return gate ? gate.run(chargeTarget(owner, active), signal, render, { channel: "media" }) : render(signal);
        },
      };
    },
    engine(owner, selection, directory, purpose, botId) {
      const engine = create(owner, selection, directory, purpose);
      if (!gate) return engine;
      return {
        ...engine,
        run: (input, callbacks) =>
          gate.within({ owner, botId, projectId: input.projectId, workload: purpose }, () =>
            engine.run(input, callbacks),
          ),
      };
    },
  };
}
