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
        ...(plugin.version ? { version: () => plugin.version!() } : {}),
        async render(prompt, references, signal) {
          const active = await registry.require(await options.principal(owner), runtimeId, "application");
          if (active.profileId !== runtime.profileId || !registry.allowsApplication(active, "creation"))
            throw new HarnessError("capabilityUnavailable", 409);
          return plugin.render(prompt, references, signal);
        },
      };
    },
    engine: createApplicationEngine(options, catalog.resolve),
  };
}
