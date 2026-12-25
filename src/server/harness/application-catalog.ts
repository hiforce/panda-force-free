import { randomUUID } from "node:crypto";
import { supportedEffort } from "../../shared/engine/runtime-selection.js";
import { HarnessError, type HarnessRuntime, type HarnessRuntimeView } from "../../shared/harness/contracts.js";
import { runtimeModels, defaultRuntimeModel } from "../../shared/harness/runtime-selection.js";
import type { ApplicationCatalogScope, ApplicationRuntimePort } from "../engines/application-tools/runtime-port.js";
import { applicationMcp } from "./application-mcp.js";
import type { HarnessAgent } from "./ports.js";
import type { HarnessPrincipal, HarnessRegistry } from "./registry.js";
import { openHarnessApplicationWorkspace, type ApplicationWorkspaceOptions } from "./workspaces.js";

export interface HarnessApplicationCatalogOptions extends ApplicationWorkspaceOptions {
  registry: HarnessRegistry;
  principal(owner: string): Promise<HarnessPrincipal>;
  now?: () => number;
}

type RuntimeCatalog = Pick<ApplicationRuntimePort, "catalog" | "discover" | "resolve" | "creationCapabilities">;

function scopeName(scope: ApplicationCatalogScope) {
  return typeof scope === "string" ? scope : undefined;
}

async function listApplicationCatalog(
  options: HarnessApplicationCatalogOptions,
  owner: string,
  scope: ApplicationCatalogScope,
) {
  const { registry } = options;
  const principal = await options.principal(owner);
  if (scope === true) return registry.catalog(principal);
  const catalog = await registry.catalog(principal, "application");
  const purpose = scopeName(scope);
  const runtimes = catalog.runtimes.filter(
    (runtime) => registry.allowsApplication(runtime, purpose) && (!purpose || runtime.enabled),
  );
  const enabledRuntimes = runtimes.filter((runtime) => runtime.enabled);
  return {
    ...catalog,
    profiles: principal.administrator
      ? catalog.profiles.filter((entry) => registry.supportsApplication(entry.id, purpose))
      : [],
    runtimes,
    defaultRuntimeId: enabledRuntimes.some((runtime) => runtime.id === catalog.defaultRuntimeId)
      ? catalog.defaultRuntimeId
      : registry.defaultApplicationRuntimeId(enabledRuntimes),
  };
}

async function probeRuntime(
  options: HarnessApplicationCatalogOptions,
  configured: HarnessRuntime,
  currentPrincipal: () => Promise<HarnessPrincipal>,
  scope: ApplicationCatalogScope,
) {
  const { registry } = options;
  const workspace = await openHarnessApplicationWorkspace(
    options,
    registry.usesHostSocket(configured.profileId),
    "catalog-",
  );
  const { cwd } = workspace;
  let bridge: Awaited<ReturnType<typeof applicationMcp>> | undefined;
  let agent: HarnessAgent | undefined;
  try {
    const purpose = scopeName(scope);
    if (registry.allowsApplication(configured, purpose))
      bridge = await applicationMcp(
        [],
        {
          signal: new AbortController().signal,
          started() {},
          call: async () => {
            throw new HarnessError("forbidden", 403);
          },
        },
        () => null,
        configured.kind === "antigravity" && registry.usesHostSocket(configured.profileId)
          ? cwd + "/.panda-mcp.sock"
          : undefined,
      );
    const principal = await currentPrincipal();
    await requireDiscoveryRevision(registry, principal, configured, scope);
    const opened = await registry.agent(
      principal,
      configured.id,
      "catalog-" + randomUUID(),
      cwd,
      bridge
        ? {
            application: {
              instructions: "Discover runtime capabilities only. No prompt is authorized.",
              mcpServer: bridge.mcpServer,
              scope: purpose,
            },
          }
        : undefined,
    );
    agent = opened.agent;
    if (opened.runtime.revision !== configured.revision) throw new HarnessError("conflict", 409);
    if ((await agent.initialize()).catalogPhase !== "initialize") await agent.create(cwd, { discoverModels: true });
  } finally {
    try {
      await agent?.close();
    } finally {
      try {
        await bridge?.close();
      } finally {
        await workspace.cleanup();
      }
    }
  }
}

function assertDiscoveryAllowed(registry: HarnessRegistry, configured: HarnessRuntime, scope: ApplicationCatalogScope) {
  if (scope !== true && !registry.allowsApplication(configured, scopeName(scope)))
    throw new HarnessError("capabilityUnavailable", 409);
}

function readyDiscovery(runtime: HarnessRuntimeView | undefined, revision: number): runtime is HarnessRuntimeView {
  return (
    !!runtime &&
    runtime.revision === revision &&
    runtime.enabled &&
    runtime.status === "ready" &&
    runtime.models.length > 0
  );
}

async function requireDiscoveryRevision(
  registry: HarnessRegistry,
  principal: HarnessPrincipal,
  configured: HarnessRuntime,
  scope: ApplicationCatalogScope,
) {
  const current = await registry.require(principal, configured.id, scope === true ? "conversation" : "application");
  if (current.revision !== configured.revision) throw new HarnessError("conflict", 409);
  assertDiscoveryAllowed(registry, current, scope);
}

export function createApplicationCatalog(options: HarnessApplicationCatalogOptions): RuntimeCatalog {
  const { registry } = options;
  const discovering = new Map<string, Promise<HarnessRuntimeView>>();
  const checked = new Map<string, { revision: number; expiresAt: number }>();
  const now = options.now ?? Date.now;
  const catalog: RuntimeCatalog["catalog"] = (owner, scope = false) => listApplicationCatalog(options, owner, scope);

  const discover: RuntimeCatalog["discover"] = async (owner, id, scope = false) => {
    const currentPrincipal = () => options.principal(owner);
    const configured = await registry.require(
      await currentPrincipal(),
      id,
      scope === true ? "conversation" : "application",
    );
    assertDiscoveryAllowed(registry, configured, scope);

    const view = (await catalog(owner, scope)).runtimes.find((runtime) => runtime.id === id);
    const key = JSON.stringify([owner, id, scope]);
    const cached = checked.get(key);
    if (
      cached?.revision === configured.revision &&
      cached.expiresAt > now() &&
      readyDiscovery(view, configured.revision)
    ) {
      await requireDiscoveryRevision(registry, await currentPrincipal(), configured, scope);
      return view;
    }

    const requestKey = JSON.stringify([owner, id, scope, configured.revision]);
    const previous = discovering.get(requestKey);
    if (previous) {
      const result = await previous;
      await requireDiscoveryRevision(registry, await currentPrincipal(), configured, scope);
      return result;
    }

    if (cached?.revision === configured.revision) checked.delete(key);
    const work = (async () => {
      await probeRuntime(options, configured, currentPrincipal, scope);
      const refreshed = (await catalog(owner, scope)).runtimes.find((runtime) => runtime.id === id);
      await requireDiscoveryRevision(registry, await currentPrincipal(), configured, scope);
      if (!refreshed || refreshed.revision !== configured.revision) throw new HarnessError("conflict", 409);
      return refreshed;
    })();
    discovering.set(requestKey, work);
    try {
      const discovered = await work;
      const latest = checked.get(key);
      if (readyDiscovery(discovered, configured.revision) && (!latest || latest.revision <= configured.revision)) {
        checked.set(key, { revision: configured.revision, expiresAt: now() + 300000 });
        if (checked.size > 128) checked.delete(checked.keys().next().value!);
      }
      return discovered;
    } finally {
      discovering.delete(requestKey);
    }
  };

  return {
    catalog,
    discover,
    creationCapabilities: (runtime, probe, model) => registry.creationCapabilities(runtime, probe, model),
    async resolve(owner, selection, scope) {
      let listed: Awaited<ReturnType<typeof catalog>> | undefined;
      let id = selection.runtimeId;
      if (!id) {
        listed = await catalog(owner, scope);
        const enabled = listed.runtimes.filter((runtime) => runtime.enabled);
        const legacyId = registry.legacyDefaultApplicationRuntimeId();
        const catalogDefaultId = listed.defaultRuntimeId;
        id =
          legacyId && enabled.some((runtime) => runtime.id === legacyId)
            ? legacyId
            : catalogDefaultId && enabled.some((runtime) => runtime.id === catalogDefaultId)
              ? catalogDefaultId
              : registry.defaultApplicationRuntimeId(enabled);
        if (!id) throw new HarnessError("notFound", 404);
      }
      const configured = await registry.require(await options.principal(owner), id, "application");
      assertDiscoveryAllowed(registry, configured, scope ?? false);
      const cached = (listed ?? (await catalog(owner, scope))).runtimes.find((runtime) => runtime.id === id);
      let runtime: HarnessRuntimeView;
      if (cached?.revision === configured.revision && cached.models.length && cached.status === "ready") {
        await requireDiscoveryRevision(registry, await options.principal(owner), configured, scope ?? false);
        runtime = cached;
      } else runtime = await discover(owner, id, scope);
      const model = selection.model || defaultRuntimeModel(runtime);
      const selected = runtimeModels(runtime).find((entry) => entry.id === model);
      if (!model || !selected) throw new HarnessError("invalidInput");
      if (scope === "creation" && runtime.models.find((m) => m.id === model)?.creationTools === false)
        throw new HarnessError("capabilityUnavailable", 409);
      const efforts = selected.efforts.map((entry) => entry.id);
      if (selection.effort && !efforts.includes(selection.effort)) throw new HarnessError("invalidInput");
      return { runtimeId: id, model, effort: supportedEffort(efforts, selection.effort, selected.defaultEffort) || "" };
    },
  };
}
