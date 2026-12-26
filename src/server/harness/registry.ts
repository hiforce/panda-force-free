import { createApplicationEngine, type HarnessApplicationEngineOptions } from "./application-engine.js";
import { RuntimeRegistryCore } from "./registry-core.js";
export type { HarnessProfile, HarnessPrincipal, HarnessRegistryOptions } from "./registry-core.js";
export class HarnessRegistry extends RuntimeRegistryCore {
  bindApplication(options: HarnessApplicationEngineOptions, resolve: Parameters<typeof createApplicationEngine>[1]) {
    if (options.registry !== this) throw new Error("Runtime registry mismatch");
    return createApplicationEngine(options, resolve, this.metadata);
  }
}
