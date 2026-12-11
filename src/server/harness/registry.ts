import { randomUUID } from "node:crypto";
import type { ConversationPrincipal as HarnessPrincipal } from "../conversation-history/memory.js";
import type { ApplicationRuntimeScope } from "../engines/application-tools/runtime-port.js";
import type { RuntimeCreationResult } from "../../shared/harness/runtime-creation.js";
import { HarnessError, type HarnessPermissionMode, type HarnessRuntime } from "../../shared/harness/contracts.js";
import type { HarnessModelConnections } from "./model-connections.js";
import type { HarnessMetadata, HarnessApplicationPolicy } from "./ports.js";
import { decode, save } from "./records.js";
import { openRegistryAgent, RuntimeObservations } from "./registry-agents.js";
import { runtimeKey, writeRuntimeSettings, type RuntimeSettings, type Defaults } from "./registry-settings.js";
import {
  HarnessRuntimeCatalog,
  runtimeAvailableTo,
  type HarnessProfile,
  type RuntimeAudience,
} from "./registry-catalog.js";
export type { HarnessProfile, HarnessPrincipal } from "./registry-catalog.js";

/** Profiles are operator-owned execution capabilities. Browser configuration can only select an installed profile. */
export class HarnessRegistry {
  private readonly profiles = new Map<string, HarnessProfile>();
  private readonly observations = new RuntimeObservations();
  private readonly runtimeCatalog: HarnessRuntimeCatalog;
  constructor(
    readonly metadata: HarnessMetadata,
    profiles: readonly HarnessProfile[],
    private readonly modelConnections?: HarnessModelConnections,
  ) {
    this.runtimeCatalog = new HarnessRuntimeCatalog(metadata, this.profiles, this.observations, modelConnections);
    for (const profile of profiles) {
      if (!/^[a-z][a-z0-9-]{0,63}$/.test(profile.id) || this.profiles.has(profile.id))
        throw new HarnessError("invalidInput");
      this.profiles.set(profile.id, profile);
    }
  }
  async initialize() {
    await this.metadata.transaction(async (tx) => {
      if (await tx.get("defaults")) return;
      const now = Date.now();
      const defaults: HarnessRuntime[] = [...this.profiles.values()]
        .filter((profile) => !profile.modelConnectorProtocol)
        .map((profile) => ({
          id: profile.id,
          name: profile.name,
          kind: profile.kind,
          profileId: profile.id,
          enabled: true,
          revision: 1,
          defaultModel: null,
          defaultEffort: null,
          access: "administrators",
          createdAt: now,
          updatedAt: now,
        }));
      if (!defaults.length) throw new HarnessError("unavailable", 503);
      for (const value of defaults) await save(tx, runtimeKey(value.id), "runtime", "application", value);
      await save(tx, "defaults", "defaults", "application", { runtimeId: defaults[0]!.id, revision: 1 });
    });
  }
  async require(principal: HarnessPrincipal, id: string, audience: RuntimeAudience = "conversation") {
    const runtime = decode<HarnessRuntime>(await this.metadata.read(runtimeKey(id)));
    if (!runtime || runtime.archivedAt || !runtime.enabled || !runtimeAvailableTo(runtime, principal, audience))
      throw new HarnessError("notFound", 404);
    if (!this.profiles.has(runtime.profileId)) throw new HarnessError("unavailable", 503);
    return runtime;
  }
  catalog(principal: HarnessPrincipal, audience: RuntimeAudience = "conversation") {
    return this.runtimeCatalog.catalog(principal, audience);
  }
  supportsApplication(profileId: string, scope?: ApplicationRuntimeScope) {
    return this.runtimeCatalog.supportsApplication(profileId, scope);
  }
  allowsApplication(runtime: HarnessRuntime, scope?: ApplicationRuntimeScope) {
    return this.runtimeCatalog.allowsApplication(runtime, scope);
  }
  hasCreationImage() {
    return [...this.profiles.values()].some((profile) => !!profile.creationImage);
  }
  creationImage(profileId: string) {
    return this.profiles.get(profileId)?.creationImage;
  }
  applicationEngine(profileId: string) {
    return this.profiles.get(profileId)?.applicationEngine;
  }
  isolatesApplicationWorkspace(profileId: string) {
    return this.profiles.get(profileId)?.isolatedApplicationWorkspace === true;
  }
  usesHostSocket(profileId: string) {
    return this.profiles.get(profileId)?.hostSocket === true;
  }
  view(runtime: HarnessRuntime, defaultId?: string) {
    return this.runtimeCatalog.view(runtime, defaultId);
  }
  async configure(principal: HarnessPrincipal, input: RuntimeSettings) {
    await this.configureRuntime(principal, input);
    return this.catalog(principal);
  }
  async create(
    principal: HarnessPrincipal,
    input: RuntimeSettings,
    operationId: string,
  ): Promise<RuntimeCreationResult> {
    const receipt = await this.configureRuntime(principal, input, operationId);
    if (!receipt) throw new HarnessError("unavailable", 503);
    return { receipt, catalog: await this.catalog(principal) };
  }
  private async configureRuntime(principal: HarnessPrincipal, input: RuntimeSettings, operationId?: string) {
    if (!principal.administrator) throw new HarnessError("forbidden", 403);
    const committed = await writeRuntimeSettings(
      {
        metadata: this.metadata,
        profiles: this.profiles,
        observe: (id, revision) => this.observations.read(id, revision)?.info,
        supportsCreation: (id) => this.supportsApplication(id, "creation"),
        connectorScope: this.modelConnections
          ? (id, protocol) => this.modelConnections!.binding(principal, id, protocol)
          : undefined,
      },
      input,
      operationId === undefined ? undefined : { owner: principal.owner, operationId },
    );
    if (committed.kind === "written")
      this.observations.configured(committed.id, committed.revision, committed.observation);
    return committed.receipt;
  }
  async setEnabled(principal: HarnessPrincipal, id: string, revision: number, enabled: boolean) {
    if (!principal.administrator) throw new HarnessError("forbidden", 403);
    if (!/^[a-zA-Z0-9-]{1,64}$/.test(id) || !Number.isSafeInteger(revision)) throw new HarnessError("invalidInput");
    const observed = this.observations.read(id, revision)?.info;
    const changed = await this.metadata.transaction(async (tx) => {
      const previous = decode<HarnessRuntime>(await tx.get(runtimeKey(id))),
        defaults = decode<Defaults>(await tx.get("defaults"))!;
      if (!previous || previous.archivedAt) throw new HarnessError("notFound", 404);
      if (previous.revision !== revision || (!enabled && defaults.runtimeId === id))
        throw new HarnessError("conflict", 409);
      if (previous.enabled === enabled) return false;
      await save(tx, runtimeKey(id), "runtime", "application", {
        ...previous,
        enabled,
        updatedAt: Date.now(),
        revision: revision + 1,
      });
      await save(tx, "defaults", "defaults", "application", { ...defaults, revision: defaults.revision + 1 });
      return true;
    });
    if (changed) this.observations.configured(id, revision + 1, observed);
    else this.observations.clearFailure(id, revision);
    return this.catalog(principal);
  }
  async remove(principal: HarnessPrincipal, id: string, revision: number) {
    if (!principal.administrator) throw new HarnessError("forbidden", 403);
    await this.metadata.transaction(async (tx) => {
      const current = decode<HarnessRuntime>(await tx.get(runtimeKey(id)));
      if (!current) throw new HarnessError("notFound", 404);
      if (current.archivedAt && current.revision === revision + 1) return;
      const defaults = decode<Defaults>(await tx.get("defaults"))!;
      if (current.revision !== revision || defaults.runtimeId === id || current.archivedAt)
        throw new HarnessError("conflict", 409);
      const now = Date.now();
      await save(tx, runtimeKey(id), "runtime", "application", {
        ...current,
        archivedAt: now,
        enabled: false,
        revision: current.revision + 1,
        updatedAt: now,
      });
      await save(tx, "defaults", "defaults", "application", { ...defaults, revision: defaults.revision + 1 });
    });
    this.observations.configured(id, revision + 1);
    return this.catalog(principal);
  }
  async agent(
    principal: HarnessPrincipal,
    id: string,
    scopeId: string,
    cwd: string,
    {
      application,
      permissionMode,
      persistentConversation,
      sharedCodex,
    }: {
      application?: HarnessApplicationPolicy;
      permissionMode?: HarnessPermissionMode;
      persistentConversation?: boolean;
      sharedCodex?: boolean;
    } = {},
  ) {
    const runtime = await this.require(principal, id, application ? "application" : "conversation"),
      profile = this.profiles.get(runtime.profileId)!;
    if (application && !this.allowsApplication(runtime, application.scope))
      throw new HarnessError("capabilityUnavailable", 409);
    const agent = await openRegistryAgent(this.observations, profile.factory, runtime, {
      owner: principal.owner,
      scopeId,
      cwd,
      application,
      permissionMode,
      persistentConversation,
      sharedCodex,
    });
    return { runtime, agent };
  }
  async probe(principal: HarnessPrincipal, id: string, cwd: string) {
    if (!principal.administrator) throw new HarnessError("forbidden", 403);
    const { agent } = await this.agent(principal, id, `probe-${randomUUID()}`, cwd);
    try {
      await agent.create(cwd, { discoverModels: true });
      return await this.catalog(principal);
    } finally {
      await agent.close();
    }
  }
}
