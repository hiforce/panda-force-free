import type { InventoryAsset, InventoryKind, ConsumptionCapabilities } from "../../shared/security-center.js";
import type { ApplicationConversationRuntime } from "./conversation-runtime.js";
import type { ApplicationOperations } from "./operations.js";
import type { ApplicationPlatform } from "./platform.js";
import type { ApplicationWorkspace } from "./workspace.js";
import type { RemoteRegistry } from "../remote-terminal/registry.js";
import type { createApplicationCli } from "./cli.js";

interface Sources {
  publication: Awaited<ReturnType<typeof import("./publication.js").createApplicationPublication>>;
  projects: ApplicationWorkspace["projects"];
  conversationRuntime: ApplicationConversationRuntime;
  botFeature: ApplicationOperations["botFeature"];
  cli: ReturnType<typeof createApplicationCli>["cliFeature"];
  accounts: ApplicationPlatform["auth"]["localAccountFeature"];
  storage: ApplicationWorkspace["originalStorage"];
  remote: RemoteRegistry;
}
function controls(interception: boolean, cancellation: boolean): ConsumptionCapabilities {
  return {
    usageReporting: null,
    requestInterception: interception,
    outputLimit: null,
    costEstimation: null,
    cancellation: cancellation || null,
    providerHardLimit: null,
  };
}
/** Export only named administrative metadata. No credential objects, paths, addresses or environment variables. */
export async function securityInventory(s: Sources, owner: string) {
  const assets: InventoryAsset[] = [],
    unavailable: InventoryKind[] = [];
  const {
    conversations: { harness, connectors },
    media,
  } = s.conversationRuntime;
  const principal = { owner, administrator: true };
  let users = [{ id: owner, name: "installation" }];
  async function collect(kind: InventoryKind, work: () => Promise<void>) {
    try {
      await work();
    } catch {
      unavailable.push(kind);
    }
  }
  await Promise.all([
    collect("runtime", async () => {
      for (const r of (await harness.registry.catalog(principal)).runtimes) {
        assets.push({
          kind: "runtime",
          id: r.id,
          name: r.name,
          source: "runtime:" + r.id,
          high: r.connectionSource === "host" || !!r.capabilities?.tools,
          controls: controls(!!r.modelConnectorId, true),
        });
      }
    }),
    collect("connector", async () => {
      const catalog = await connectors.registry.catalog(principal);
      for (const c of catalog.connections) {
        const model = catalog.types.find((t) => t.id === c.typeId)?.capabilities?.includes("model-api");
        assets.push({
          kind: "connector",
          id: c.id,
          name: c.name,
          high: true,
          ...(model ? { source: "connector:" + c.id, controls: controls(true, false) } : {}),
        });
      }
    }),
    collect("storage", async () => {
      for (const r of await s.storage.storage.list())
        assets.push({ kind: "storage", id: r.id, name: r.name, high: true });
    }),
    collect("bot", async () => {
      for (const b of await s.botFeature.listAssistants(owner)) {
        const keys = await s.botFeature.assistantKeys(owner, b.id);
        assets.push({
          kind: "bot",
          id: b.id,
          name: b.name,
          high: true,
          count: keys.filter((k) => !k.revokedAt && (!k.expiresAt || Number(k.expiresAt) > Date.now())).length,
        });
      }
    }),
    collect("media", async () => {
      if (!media.executors) {
        unavailable.push("media", "credential");
        return;
      }
      const { executors, credentials } = await media.executors.list(owner);
      for (const e of executors)
        assets.push({
          kind: "media",
          id: e.id,
          name: e.name,
          high: true,
          source: "media:" + e.id,
          controls: controls(false, false),
        });
      for (const c of credentials) assets.push({ kind: "credential", id: c.id, name: c.name, high: true });
    }),
    collect("remote", async () => {
      for (const r of s.remote.list(owner)) assets.push({ kind: "remote", id: r.id, name: r.name, high: true });
    }),
    collect("cli", async () => {
      if (!s.cli.inventory) {
        unavailable.push("cli");
        return;
      }
      for (const c of await s.cli.inventory(owner))
        if (!c.revokedAt) assets.push({ kind: "cli", id: c.id, name: c.name, high: true });
    }),
    collect("mail", async () => {
      if (!s.accounts) {
        unavailable.push("mail");
        return;
      }
      users = (await s.accounts.accounts.projectDirectory()).map((u) => ({ id: u.owner, name: u.username }));
      if ((await s.accounts.mail.overview()).configured)
        assets.push({ kind: "mail", id: "smtp", name: "SMTP", high: true });
    }),
  ]);
  await collect("publication", async () => {
    const feature = s.publication.sitePublicationFeature;
    for (const project of (await s.projects.catalog.snapshot()).projects) {
      const rows = [
        ...(await feature.accounts.list(owner, project.id)),
        ...(await feature.connections.list(owner, project.id)),
      ];
      for (const row of rows) assets.push({ kind: "publication", id: row.id, name: row.name, high: true });
    }
  });
  const display = (name: string) => (/:\/\/|[\\/]|[\r\n]|[A-Za-z0-9_-]{32,}/.test(name) ? "•••" : name.slice(0, 100));
  return {
    assets: assets
      .map((a) => ({ ...a, name: display(a.name) }))
      .sort((a, b) => a.kind.localeCompare(b.kind) || a.name.localeCompare(b.name)),
    unavailable,
    users: users.map((u) => ({ ...u, name: display(u.name) })),
  };
}
