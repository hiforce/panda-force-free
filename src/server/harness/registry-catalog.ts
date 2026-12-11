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
  type HarnessRuntime,
  type HarnessRuntimeView,
  type HarnessProfileView,
} from "../../shared/harness/contracts.js";
import type { HarnessModelConnections } from "./model-connections.js";
import type { HarnessAgentFactory, HarnessMetadata } from "./ports.js";
import { decode } from "./records.js";
import type { RuntimeObservations } from "./registry-agents.js";
import { runtimeCreationScope, type Defaults } from "./registry-settings.js";
export interface HarnessProfile extends HarnessProfileView {
  factory: HarnessAgentFactory;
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

export function runtimeAvailableTo(runtime: HarnessRuntime, principal: HarnessPrincipal, audience: RuntimeAudience) {
  return (
    principal.administrator ||
    runtime.access === "members" ||
    (audience === "application" && runtime.id === "codex" && runtime.profileId === "codex")
  );
}

/** Policy and public catalog projection share the same runtime capability rules. */
export class HarnessRuntimeCatalog {
  constructor(
    private readonly metadata: HarnessMetadata,
    private readonly profiles: ReadonlyMap<string, HarnessProfile>,
    private readonly observations: RuntimeObservations,
    private readonly modelConnections?: HarnessModelConnections,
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
            (principal.administrator || (runtime.enabled && runtimeAvailableTo(runtime, principal, audience))),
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
    const { info, error } = this.observations.read(runtime.id, runtime.revision) ?? {};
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
      isDefault: runtime.id === defaultId,
      status: error ?? (profile ? (info ? "ready" : "unknown") : "unavailable"),
      capabilities: info?.capabilities ?? null,
      ...(info?.protocol ? { protocol: info.protocol } : {}),
      models: info?.models ?? [],
      ...(error ? { error } : {}),
    };
  }
}
