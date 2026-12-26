import { discoveredCapabilities } from "./turn-capabilities.js";
import type { Admission } from "../security/control/admission.js";
import { guardedAgent } from "./guarded-agent.js";
import { randomUUID } from "node:crypto";
import type { ConversationPrincipal as HarnessPrincipal } from "../conversation-history/memory.js";
import type { ApplicationRuntimeScope } from "../engines/application-tools/runtime-port.js";
import type { RuntimeCreationResult } from "../../shared/harness/runtime-creation.js";
import {
  HarnessError,
  type HarnessPermissionMode,
  type HarnessRuntime,
  type HarnessRuntimeView,
} from "../../shared/harness/contracts.js";
import { harnessCreationCapabilities } from "./creation-capabilities.js";
import {
  isLegacyApplicationProfile,
  resolveDefaultApplicationRuntimeId,
  resolveLegacyDefaultApplicationRuntimeId,
} from "./legacy-codex-compat.js";
import type { ModelConnectionResolver } from "./model-connections.js";
import type { HarnessAgentInfo, HarnessMetadata, HarnessApplicationPolicy } from "./ports.js";
import { decode, save } from "./records.js";
import { openRegistryAgent, RuntimeObservations } from "./registry-agents.js";
import {
  configuredRuntime,
  runtimeKey,
  writeRuntimeSettings,
  type RuntimeSettings,
  type Defaults,
} from "./registry-settings.js";
import {
  HarnessRuntimeCatalog,
  runtimeAvailableTo,
  type HarnessProfile,
  type RuntimeAudience,
} from "./registry-catalog.js";
export type { HarnessProfile, HarnessPrincipal } from "./registry-catalog.js";

export interface HarnessRegistryOptions {
  now?: () => number;
  staleAfterMs?: number;
  admission?: Admission;
  probeCooldownMs?: number;
}

/** Profiles are operator-owned execution capabilities. Browser configuration can only select an installed profile. */
export abstract class RuntimeRegistryCore {
  readonly admission?: Admission;
  private readonly profiles = new Map<string, HarnessProfile>();
  private readonly applicationCatalog: HarnessRuntimeCatalog;
  private readonly runtimeCatalog: HarnessRuntimeCatalog;
  private readonly now: () => number;
  private readonly probes: RuntimeProbes;
  constructor(
    protected readonly metadata: HarnessMetadata,
    profiles: readonly HarnessProfile[],
    private readonly modelConnections?: ModelConnectionResolver,
    options: HarnessRegistryOptions = {},
  ) {
    this.admission = options.admission;
    this.now = options.now ?? Date.now;
    this.probes = new RuntimeProbes(this.now, options.probeCooldownMs ?? 5000);
    // Application agents may use different credentials, sockets, models and permission modes.
    const catalog = () =>
      new HarnessRuntimeCatalog(
        metadata,
        this.profiles,
        new RuntimeObservations(this.now, options.staleAfterMs),
        modelConnections,
      );
    this.runtimeCatalog = catalog();
    this.applicationCatalog = catalog();
    for (const profile of profiles) {
      if (!/^[a-z][a-z0-9-]{0,63}$/.test(profile.id) || this.profiles.has(profile.id))
        throw new HarnessError("invalidInput");
      this.profiles.set(profile.id, profile);
    }
  }
  async initialize() {
    await initializeProfiles(this.metadata, this.profiles);
  }
  async require(principal: HarnessPrincipal, id: string, audience: RuntimeAudience = "conversation") {
    const runtime = decode<HarnessRuntime>(await this.metadata.read(runtimeKey(id)));
    if (
      !runtime ||
      runtime.archivedAt ||
      !runtime.enabled ||
      !runtimeAvailableTo(runtime, principal, audience, this.profiles.get(runtime.profileId))
    )
      throw new HarnessError("notFound", 404);
    if (!this.profiles.has(runtime.profileId)) throw new HarnessError("unavailable", 503);
    return runtime;
  }
  catalog(principal: HarnessPrincipal, audience: RuntimeAudience = "conversation") {
    return (audience === "application" ? this.applicationCatalog : this.runtimeCatalog).catalog(principal, audience);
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
  creationCapabilities(runtime: HarnessRuntimeView, probe?: () => Promise<boolean | string>, model?: string) {
    return harnessCreationCapabilities(runtime, probe, model, this.profiles.get(runtime.profileId)?.descriptor);
  }
  applicationEngine(profileId: string) {
    return this.profiles.get(profileId)?.applicationEngine;
  }
  defaultApplicationRuntimeId(runtimes: readonly Pick<HarnessRuntime, "id" | "profileId">[]) {
    return resolveDefaultApplicationRuntimeId(this.profiles, runtimes);
  }
  legacyDefaultApplicationRuntimeId() {
    return resolveLegacyDefaultApplicationRuntimeId(this.profiles);
  }
  isLegacyApplicationProfile(profileId: string) {
    return isLegacyApplicationProfile(profileId, this.profiles.get(profileId));
  }
  isolatesApplicationWorkspace(profileId: string) {
    return this.profiles.get(profileId)?.isolatedApplicationWorkspace === true;
  }
  applicationMcpSocket(profileId: string, cwd: string) {
    const profile = this.profiles.get(profileId);
    return profile?.hostSocket && profile.applicationMcpTransport === "workspace-socket"
      ? cwd + "/.panda-mcp.sock"
      : undefined;
  }
  usesHostSocket(profileId: string) {
    return this.profiles.get(profileId)?.hostSocket === true;
  }
  applicationView(runtime: HarnessRuntime) {
    return this.applicationCatalog.view(runtime);
  }
  view(runtime: HarnessRuntime, defaultId?: string) {
    return this.runtimeCatalog.view(runtime, defaultId);
  }
  private readonly previewCache = new RuntimePreviews();
  preview(principal: HarnessPrincipal, profileId: string, cwd: string) {
    return this.previewCache.preview(principal, profileId, cwd, this.profiles, this.now, (runtime) =>
      this.view(runtime),
    );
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
    const previousObservation =
      input.id && input.revision !== undefined
        ? this.runtimeCatalog.observations.read(input.id, input.revision)
        : undefined;
    const committed = await writeRuntimeSettings(
      {
        metadata: this.metadata,
        profiles: this.profiles,
        observe: (id, revision) => {
          if (input.id) return this.runtimeCatalog.observations.read(id, revision)?.info;
          const item = this.previewCache.previews.get(JSON.stringify([principal.owner, input.profileId]));
          return item && item.until > this.now() ? item.info : undefined;
        },
        supportsCreation: (id) => this.supportsApplication(id, "creation"),
        connectorScope: this.modelConnections
          ? (id, protocol) => this.modelConnections!.binding(principal, id, protocol)
          : undefined,
      },
      input,
      operationId === undefined ? undefined : { owner: principal.owner, operationId },
    );
    if (committed.kind === "written") {
      const carried =
        previousObservation && previousObservation.info === committed.observation
          ? previousObservation
          : committed.observation;
      this.runtimeCatalog.observations.configured(committed.id, committed.revision, carried);
      if (!input.id && carried)
        this.runtimeCatalog.observations.verified({ id: committed.id, revision: committed.revision });
    }
    return committed.receipt;
  }
  async setEnabled(principal: HarnessPrincipal, id: string, revision: number, enabled: boolean) {
    if (!principal.administrator) throw new HarnessError("forbidden", 403);
    if (!/^[a-zA-Z0-9-]{1,64}$/.test(id) || !Number.isSafeInteger(revision)) throw new HarnessError("invalidInput");
    const observed = this.runtimeCatalog.observations.read(id, revision);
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
    if (changed) this.runtimeCatalog.observations.configured(id, revision + 1, observed);
    else this.runtimeCatalog.observations.clearFailure(id, revision);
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
    this.runtimeCatalog.observations.configured(id, revision + 1);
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
    const agent = await openRegistryAgent(
      application ? this.applicationCatalog.observations : this.runtimeCatalog.observations,
      profile.factory,
      runtime,
      {
        owner: principal.owner,
        scopeId,
        cwd,
        application,
        permissionMode,
        persistentConversation,
        sharedCodex,
      },
    );
    return { runtime, agent: guardedAgent(agent, this.admission, principal.owner, runtime) };
  }
  invalidateObservation(id: string, revision: number) {
    this.runtimeCatalog.observations.invalidate(id, revision);
    this.applicationCatalog.observations.invalidate(id, revision);
  }
  async probe(principal: HarnessPrincipal, id: string, cwd: string, options: { allowCached?: boolean } = {}) {
    if (!principal.administrator) throw new HarnessError("forbidden", 403);
    const runtime = await this.require(principal, id);
    await this.probes.discover(
      runtime,
      options.allowCached,
      this.runtimeCatalog.observations,
      async () => (await this.agent(principal, id, `probe-${randomUUID()}`, cwd)).agent,
      cwd,
    );
    return this.catalog(principal);
  }
}

class RuntimeProbes {
  private readonly probing = new Map<string, Promise<void>>();
  constructor(
    private readonly now: () => number,
    private readonly probeCooldownMs: number,
  ) {}
  async discover(
    runtime: HarnessRuntime,
    allowCached: boolean | undefined,
    observations: RuntimeObservations,
    open: () => Promise<import("./ports.js").HarnessAgent>,
    cwd: string,
  ) {
    const current = observations.read(runtime.id, runtime.revision);
    if (
      allowCached &&
      current?.info &&
      !current.error &&
      current.lastVerifiedAt !== undefined &&
      this.now() - current.lastVerifiedAt < this.probeCooldownMs
    ) {
      return;
    }
    const key = `${runtime.id}@${runtime.revision}`;
    let pending = this.probing.get(key);
    if (!pending) {
      pending = (async () => {
        const agent = await open();
        try {
          await agent.create(cwd, { discoverModels: true });
        } finally {
          await agent.close();
        }
      })().finally(() => {
        if (this.probing.get(key) === pending) this.probing.delete(key);
      });
      this.probing.set(key, pending);
    }
    await pending;
  }
}

class RuntimePreviews {
  readonly previews = new Map<
    string,
    { until: number; info?: HarnessAgentInfo; pending?: Promise<HarnessRuntimeView> }
  >();
  async preview(
    principal: HarnessPrincipal,
    profileId: string,
    cwd: string,
    profiles: ReadonlyMap<string, HarnessProfile>,
    now: () => number,
    baseView: (runtime: HarnessRuntime) => HarnessRuntimeView,
  ) {
    if (!principal.administrator) throw new HarnessError("forbidden", 403);
    const profile = profiles.get(profileId);
    if (!profile || profile.modelConnectorProtocol) throw new HarnessError("invalidInput");
    const key = JSON.stringify([principal.owner, profileId]);
    for (const [id, item] of this.previews) if (!item.pending && item.until <= now()) this.previews.delete(id);
    const previous = this.previews.get(key);
    if (previous?.pending) return previous.pending;
    if (this.previews.size >= 128 && !previous) throw new HarnessError("unavailable", 503);
    const runtime = configuredRuntime(
      randomUUID(),
      {
        profileId,
        name: profile.name,
        enabled: true,
        access: "administrators",
        defaultModel: null,
        defaultEffort: null,
      },
      profile,
      null,
    );
    const view = (info: HarnessAgentInfo): HarnessRuntimeView => ({
      ...baseView(runtime),
      ...discoveredCapabilities(runtime.kind, info),
      status: "ready",
      protocol: info.protocol,
    });
    if (previous?.info) return view(previous.info);
    const item: { until: number; info?: HarnessAgentInfo; pending?: Promise<HarnessRuntimeView> } = { until: 0 };
    this.previews.set(key, item);
    item.pending = (async () => {
      const agent = await profile.factory.create(runtime, {
        owner: principal.owner,
        cwd,
        scopeId: "probe-" + runtime.id,
        permissionMode: "ask",
      });
      try {
        const initial = await agent.initialize();
        const info =
          initial.catalogPhase === "initialize"
            ? initial
            : ((await agent.create(cwd, { discoverModels: true })).info ?? initial);
        item.info = structuredClone(info);
        item.until = now() + 300000;
        return view(item.info);
      } finally {
        await agent.close();
      }
    })().finally(() => {
      item.pending = undefined;
      if (!item.info) this.previews.delete(key);
    });
    return item.pending;
  }
}

async function initializeProfiles(metadata: HarnessMetadata, profiles: ReadonlyMap<string, HarnessProfile>) {
  await metadata.transaction(async (tx) => {
    if (await tx.get("defaults")) return;
    const now = Date.now();
    const defaults: HarnessRuntime[] = [...profiles.values()]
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
