import { describeModels } from "./model-capabilities.js";
import type { ConversationPrincipal as HarnessPrincipal } from "../conversation-history/memory.js";
import type {
  ApplicationImageRenderer,
  ApplicationRuntimePurpose,
  ApplicationRuntimeSelection,
  ApplicationRuntimeScope,
} from "../engines/application-tools/runtime-port.js";
import type { ApplicationToolEngine } from "../../shared/engine/application-tools.js";
import {
  type HarnessCatalog,
  type HarnessProviderDescriptor,
  type HarnessRuntime,
  type HarnessRuntimeView,
  type HarnessProfileView,
} from "../../shared/harness/contracts.js";
import type { ModelConnectionResolver } from "./model-connections.js";
import type { HarnessAgentFactory, HarnessMetadata } from "./ports.js";
import { decode } from "./records.js";
import { isLegacyApplicationCompatible } from "./legacy-codex-compat.js";
import type { RuntimeObservations } from "./registry-agents.js";
import { runtimeCreationScope, type Defaults } from "./registry-settings.js";
export interface HarnessProfile extends HarnessProfileView {
  factory: HarnessAgentFactory;
  prepareRuntime?(): Promise<void>;
  /** Server-only active reviewed descriptor bound during profile assembly; never serialized to browsers. */
  descriptor?: HarnessProviderDescriptor;
  /** Server-only legacy application-audience compatibility flag; never serialized to browsers. */
  applicationCompatible?: boolean;
  conversationOnly?: boolean;
  /** Newly reviewed application adapters require the operator to opt in. */
  creationRequiresOptIn?: boolean;
  applicationScopes?: readonly ApplicationRuntimeScope[];
  isolatedApplicationWorkspace?: boolean;
  applicationEngine?(
    selection: ApplicationRuntimeSelection,
    directory: string,
    purpose: ApplicationRuntimePurpose,
  ): ApplicationToolEngine;
  hostSocket?: boolean;
  creationImage?: ApplicationImageRenderer;
}
export type { ConversationPrincipal as HarnessPrincipal } from "../conversation-history/memory.js";

export type RuntimeAudience = "conversation" | "application";

export function runtimeAvailableTo(
  runtime: HarnessRuntime,
  principal: HarnessPrincipal,
  audience: RuntimeAudience,
  profile?: Pick<HarnessProfile, "applicationCompatible">,
) {
  return (
    principal.administrator ||
    runtime.access === "members" ||
    (audience === "application" && isLegacyApplicationCompatible(runtime, profile))
  );
}

/** Policy and public catalog projection share the same runtime capability rules. */
export class HarnessRuntimeCatalog {
  constructor(
    private readonly metadata: HarnessMetadata,
    private readonly profiles: ReadonlyMap<string, HarnessProfile>,
    private readonly observations: RuntimeObservations,
    private readonly modelConnections?: ModelConnectionResolver,
  ) {}
  async catalog(principal: HarnessPrincipal, audience: RuntimeAudience = "conversation"): Promise<HarnessCatalog> {
    const defaults = decode<Defaults>(await this.metadata.read("defaults"));
    const values = (await this.metadata.list("runtime")).map((row) => decode<HarnessRuntime>(row)!);
    return {
      revision: defaults?.revision ?? 0,
      defaultRuntimeId: defaults?.runtimeId ?? "",
      canManage: principal.administrator,
      ...(principal.administrator ? { creationScope: runtimeCreationScope(principal.owner) } : {}),
      profiles: principal.administrator
        ? [...this.profiles.values()].map(
            ({
              factory: _factory,
              prepareRuntime: _prepareRuntime,
              descriptor: _descriptor,
              applicationCompatible: _applicationCompatible,
              conversationOnly: _scope,
              creationRequiresOptIn: optIn,
              applicationScopes: _applicationScopes,
              isolatedApplicationWorkspace: _isolated,
              applicationEngine: _applicationEngine,
              hostSocket: socket,
              creationImage: _creationImage,
              ...view
            }) => ({
              ...view,
              creationSupported: this.supportsApplication(view.id, "creation"),
              creationDefaultEnabled: this.supportsApplication(view.id, "creation") && !optIn,
              connectionSource: socket
                ? "host"
                : (view.connectionSource ?? (view.deployment === "remote" ? "remote" : "process")),
            }),
          )
        : [],
      ...(principal.administrator && this.modelConnections
        ? { modelConnections: await this.modelConnections.catalog(principal) }
        : {}),
      runtimes: values
        .filter(
          (runtime) =>
            !runtime.archivedAt &&
            (principal.administrator ||
              (runtime.enabled &&
                runtimeAvailableTo(runtime, principal, audience, this.profiles.get(runtime.profileId)))),
        )
        .map((runtime) => this.view(runtime, defaults?.runtimeId)),
    };
  }
  supportsApplication(profileId: string, scope?: ApplicationRuntimeScope) {
    const profile = this.profiles.get(profileId);
    return (
      !!profile &&
      (scope === "project-memory"
        ? profile.applicationScopes?.includes(scope) === true
        : !profile.conversationOnly || (scope !== undefined && profile.applicationScopes?.includes(scope) === true))
    );
  }
  allowsApplication(runtime: HarnessRuntime, scope?: ApplicationRuntimeScope) {
    return (
      this.supportsApplication(runtime.profileId, scope) &&
      (scope !== "bots" || runtime.botEnabled !== false) &&
      (scope !== "creation" ||
        (runtime.creationEnabled ?? !this.profiles.get(runtime.profileId)?.creationRequiresOptIn))
    );
  }
  view(runtime: HarnessRuntime, defaultId?: string): HarnessRuntimeView {
    const observation = this.observations.read(runtime.id, runtime.revision);
    const info = observation?.info;
    const error = observation?.error;
    const profile = this.profiles.get(runtime.profileId);
    return {
      ...runtime,
      botEnabled: runtime.botEnabled !== false,
      botSupported: this.supportsApplication(runtime.profileId, "bots"),
      creationSupported: this.supportsApplication(runtime.profileId, "creation"),
      creationEnabled: this.allowsApplication(runtime, "creation"),
      deployment: profile?.deployment ?? "local",
      ...(profile
        ? ({
            connectionSource: profile.hostSocket
              ? "host"
              : (profile.connectionSource ?? (profile.deployment === "remote" ? "remote" : "process")),
          } as const)
        : {}),
      ...(profile?.presentation ? { presentation: profile.presentation } : {}),
      isDefault: runtime.id === defaultId,
      status: this.observations.status(observation, !!profile),
      ...(observation?.lastVerifiedAt !== undefined ? { lastVerifiedAt: observation.lastVerifiedAt } : {}),
      ...(observation?.lastFailedAt !== undefined ? { lastFailedAt: observation.lastFailedAt } : {}),
      capabilities: info?.capabilities ?? null,
      ...(info?.protocol ? { protocol: info.protocol } : {}),
      models: describeModels(runtime.kind, info?.models ?? []),
      ...(error ? { error } : {}),
    };
  }
}
