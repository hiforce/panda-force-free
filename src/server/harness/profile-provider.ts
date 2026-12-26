import type { EngineDriver } from "../../shared/engine/contracts.js";
import { HarnessError, type HarnessKind, type HarnessProviderDescriptor } from "../../shared/harness/contracts.js";
import { installedHarnessType } from "../plugins/harness-types.js";
import type { SystemPluginCatalog, SystemPluginDefinition } from "../plugins/system-catalog.js";
import type { ModelConnectionResolver } from "./model-connections.js";
import type { HarnessProfile } from "./registry.js";

export interface HarnessProfileContext {
  stateRoot: string;
  driver: EngineDriver;
  env: NodeJS.ProcessEnv;
  modelConnections?: ModelConnectionResolver;
}

export interface HostHarnessProfileInput {
  socketPath: string;
  configuration: Readonly<Record<string, unknown>>;
}

export type HostHarnessCapabilities = Pick<
  HarnessProfile,
  | "factory"
  | "applicationScopes"
  | "applicationEngine"
  | "isolatedApplicationWorkspace"
  | "applicationMcpTransport"
  | "creationImage"
>;

export interface HarnessProfileRegistration {
  /** Profile ordering retains configured runtime selection across releases. */
  initialProfiles?(): readonly HarnessProfile[];
  hostProfile?(input: HostHarnessProfileInput): HostHarnessCapabilities;
  lateProfiles?(): readonly HarnessProfile[];
  connectedProfile?(): HarnessProfile | undefined;
}

/** Reviewed provider modules own native connection construction and their application capabilities. */
export interface HarnessProfileProvider {
  readonly kind: HarnessKind;
  register(context: HarnessProfileContext, descriptor?: HarnessProviderDescriptor): HarnessProfileRegistration;
}

export type RegisteredHarnessProfileProvider = HarnessProfileRegistration & {
  kind: HarnessKind;
  descriptor: HarnessProviderDescriptor;
};

export function bindHarnessProfileProviders(
  catalog: SystemPluginCatalog,
  providers: readonly HarnessProfileProvider[],
  context: HarnessProfileContext,
): RegisteredHarnessProfileProvider[] {
  const adapters = new Map<string, HarnessProfileProvider>();
  for (const provider of providers) {
    if (adapters.has(provider.kind)) throw new HarnessError("invalidInput");
    adapters.set(provider.kind, provider);
  }
  const bound = catalog.bind(
    "harness",
    new Map<string, (definition: SystemPluginDefinition) => RegisteredHarnessProfileProvider>(
      [...adapters].map(([id, provider]) => [
        id,
        (definition) => {
          if (definition.typeId !== provider.kind) throw new HarnessError("invalidInput");
          const descriptor = installedHarnessType(definition.typeId, undefined, catalog);
          return { ...provider.register(context, descriptor), kind: provider.kind, descriptor };
        },
      ]),
    ),
  );
  // A missing shipped definition must not silently discard configured operator runtimes.
  if (bound.length !== adapters.size) throw new HarnessError("invalidInput");
  return bound;
}
