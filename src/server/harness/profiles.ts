import type { EngineDriver } from "../../shared/engine/contracts.js";
import { HarnessError } from "../../shared/harness/contracts.js";
import { installedHarnessType } from "../plugins/harness-types.js";
import { systemPluginCatalog, type SystemPluginCatalog } from "../plugins/system-catalog.js";
import type { ModelConnectionResolver } from "./model-connections.js";
import { operatorSocketPath, profileEntries, profileIdentity } from "./profile-configuration.js";
import {
  bindHarnessProfileProviders,
  type HarnessProfileContext,
  type HarnessProfileProvider,
  type RegisteredHarnessProfileProvider,
} from "./profile-provider.js";
import { harnessProfileProviders } from "./profile-providers.js";
import type { HarnessProfile } from "./registry.js";

function ownedProfiles(provider: RegisteredHarnessProfileProvider, profiles: readonly HarnessProfile[]) {
  return profiles.map((profile) => {
    if (profile.kind !== provider.kind) throw new HarnessError("invalidInput");
    if (
      profile.modelConnectorProtocol !== undefined &&
      profile.modelConnectorProtocol !== provider.descriptor.modelConnectorProtocol
    )
      throw new HarnessError("invalidInput");
    return {
      ...profile,
      descriptor: provider.descriptor,
      presentation: profile.presentation ?? provider.descriptor.presentation,
    };
  });
}

/** Platform assembly has no provider-specific native connection or capability logic. */
export function assembleHarnessProfiles(
  catalog: SystemPluginCatalog,
  providers: readonly HarnessProfileProvider[],
  context: HarnessProfileContext,
): HarnessProfile[] {
  const registered = bindHarnessProfileProviders(catalog, providers, context);
  const profiles = registered.flatMap((provider) => ownedProfiles(provider, provider.initialProfiles?.() ?? []));
  const byKind = new Map<string, RegisteredHarnessProfileProvider>(
    registered.map((provider) => [provider.kind, provider]),
  );
  for (const configuration of profileEntries(context.env.PANDA_FORCE_HOST_HARNESS_PROFILES)) {
    const type = installedHarnessType(configuration.kind, "host", catalog);
    const provider = byKind.get(type.kind);
    if (!provider?.hostProfile) throw new HarnessError("invalidInput");
    const socketPath = operatorSocketPath(configuration.socketPath);
    profiles.push({
      ...provider.hostProfile({ socketPath, configuration }),
      ...profileIdentity(configuration),
      kind: provider.kind,
      deployment: "local",
      descriptor: provider.descriptor,
      presentation: provider.descriptor.presentation,
      conversationOnly: true,
      hostSocket: true,
    });
  }
  profiles.push(...registered.flatMap((provider) => ownedProfiles(provider, provider.lateProfiles?.() ?? [])));
  for (const provider of registered) {
    const profile = provider.connectedProfile?.();
    if (profile) profiles.push(...ownedProfiles(provider, [profile]));
  }
  for (const profile of profiles)
    installedHarnessType(
      profile.kind,
      profile.hostSocket
        ? "host"
        : (profile.connectionSource ?? (profile.deployment === "remote" ? "remote" : "process")),
      catalog,
    );
  return profiles;
}

export function harnessProfiles(
  stateRoot: string,
  driver: EngineDriver,
  env: NodeJS.ProcessEnv = process.env,
  modelConnections?: ModelConnectionResolver,
): HarnessProfile[] {
  return assembleHarnessProfiles(systemPluginCatalog(), harnessProfileProviders, {
    stateRoot,
    driver,
    env,
    modelConnections,
  });
}
