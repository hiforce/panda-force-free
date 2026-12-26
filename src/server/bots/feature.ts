import { botQueueQuery } from "./queue-query.js";
import type { BotRepository } from "./repository.js";
import type { ApplicationToolEngine } from "../../shared/engine/application-tools.js";
import type { BotConfig } from "../../shared/bots/contracts.js";
import { join } from "node:path";
import { BotError } from "../../shared/bots/contracts.js";
import type { RouteContext } from "../http/router.js";
import type { CodexConnection } from "../engines/codex-transport.js";
import { createCodexApplicationEngine } from "../engines/application-tools/codex.js";
import { BotStore } from "./store.js";
import { BotWorker } from "./worker.js";
import { prepareBotProfile } from "./profile.js";
import { createBotIntegrationFeature } from "./integrations/feature.js";
import { createBotWorkspaceFeature } from "./workspace/feature.js";
import type { BotChatContextPort } from "./workspace/chat-context.js";
import type { ApplicationRuntimePort } from "../engines/application-tools/runtime-port.js";
import { botBrowserRoutes } from "./browser-routes.js";
import { createExternalBotTaskHandler } from "./external-tasks.js";

export function createBotFeature(options: {
  stateRoot: string;
  version: string;
  connection: CodexConnection;
  owner(context: RouteContext): string;
  engine?: (bot: BotConfig) => ApplicationToolEngine;
  chatEngine?: (bot: BotConfig) => ApplicationToolEngine;
  store?: BotRepository;
  chatContext?: BotChatContextPort;
  runtimes?: ApplicationRuntimePort;
  admission?: import("../security/control/admission.js").Admission;
}) {
  const store = options.store ?? new BotStore(join(options.stateRoot, "data", "bot-tasks.sqlite")),
    scratchRoot = join(options.stateRoot, "bots");
  const worker = new BotWorker(
    store,
    options.engine ??
      ((bot) =>
        options.runtimes
          ? options.runtimes.engine(bot.owner, bot, join(scratchRoot, bot.id), "bots", bot.id)
          : createCodexApplicationEngine({
              connection: options.connection,
              scratchDirectory: join(scratchRoot, bot.id),
              version: options.version,
              purpose: "bots",
              ...(bot.model ? { model: bot.model } : {}),
              effort: bot.effort ?? "",
              timeoutMs: 180000,
            })),
    scratchRoot,
  );
  let closed = false;
  const integrations = createBotIntegrationFeature({
    ...options,
    store,
    wakeTasks: () => {
      worker.tick();
    },
  });
  const workspace = createBotWorkspaceFeature({ ...options, store, engine: options.chatEngine });
  const validateSelection = async (owner: string, value: Record<string, unknown>, previous?: BotConfig) => {
    if (!options.runtimes || !["runtimeId", "model", "effort"].some((key) => key in value)) return;
    if (!value.runtimeId && !previous?.runtimeId) return;
    for (const key of ["runtimeId", "model", "effort"] as const)
      if (key in value && typeof value[key] !== "string") throw new BotError("invalidInput");
    if (
      previous &&
      (value.runtimeId ?? previous.runtimeId ?? "codex") === (previous.runtimeId ?? "codex") &&
      (value.model ?? previous.model) === previous.model &&
      (value.effort ?? previous.effort ?? "") === (previous.effort ?? "")
    )
      return;
    const switched = value.runtimeId !== undefined && value.runtimeId !== (previous?.runtimeId ?? "codex");
    try {
      await options.runtimes.resolve(
        owner,
        {
          runtimeId: String(value.runtimeId ?? previous?.runtimeId ?? "codex"),
          model: String(value.model ?? (switched ? "" : previous?.model) ?? ""),
          effort: String(value.effort ?? (switched ? "" : previous?.effort) ?? ""),
        },
        "bots",
      );
    } catch {
      throw new BotError("runtimeSelectionUnavailable", 409);
    }
  };
  const configureAssistant = async (
    owner: string,
    input: Record<string, unknown>,
    id?: string,
    expectedRevision?: number,
  ) => {
    const prepared = await prepareBotProfile(owner, input);
    await validateSelection(owner, prepared.value, id ? await store.bot(owner, id) : undefined);
    const bot = await store.configureBot(owner, prepared.value, id, prepared.image, expectedRevision);
    if (id) worker.tick();
    return bot;
  };
  const routes = botBrowserRoutes({ store, worker, configureAssistant, owner: options.owner, closed: () => closed });
  return {
    routes: [...integrations.routes, ...workspace.routes, ...routes],
    configureAssistant,
    async issueAssistantKey(owner: string, id: string, value: Record<string, unknown>) {
      const bot = await store.bot(owner, id);
      return await store.issue(owner, { ...value, botIds: [bot.id] });
    },
    async revokeAssistantKey(owner: string, id: string, keyId: string) {
      const bot = await store.bot(owner, id);
      const key = (await store.keys(owner)).find(({ id }) => id === keyId);
      if (!key || !Array.isArray(key.botIds) || key.botIds.length !== 1 || key.botIds[0] !== bot.id)
        throw new BotError("notFound", 404);
      if (!key.revokedAt) await store.revoke(owner, keyId);
      return { id: keyId, revoked: true };
    },
    listAssistants: (owner: string) => store.bots(owner),
    readAssistant: (owner: string, id: string) => store.bot(owner, id),
    async assistantKeys(owner: string, id: string) {
      const bot = await store.bot(owner, id);
      return (await store.keys(owner))
        .filter((key) => Array.isArray(key.botIds) && key.botIds.includes(bot.id))
        .map(({ id, name, createdAt, expiresAt, revokedAt, lastUsedAt }) => ({
          id,
          name,
          createdAt,
          expiresAt,
          revokedAt,
          lastUsedAt,
        }));
    },
    gadgetSummary: async (owner: string) => {
      const queue = await store.queue(owner, botQueueQuery(new URLSearchParams("limit=25")));
      return { counts: queue.counts ?? {}, total: queue.total };
    },
    refreshSessions: "refreshSessions" in store ? store.refreshSessions?.bind(store) : undefined,
    isSession: (id: string) => store.hasSession(id),
    start: () => {
      worker.start();
      workspace.start();
      integrations.start();
    },
    handle: createExternalBotTaskHandler(store, worker, () => closed, options.admission),
    async close() {
      closed = true;
      await integrations.close();
      await workspace.close();
      await worker.close();
      await store.close();
    },
  };
}
