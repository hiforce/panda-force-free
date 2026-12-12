import { join } from "node:path";
import { BotError, type BotConfig } from "../../../shared/bots/contracts.js";
import type { ApplicationToolEngine } from "../../../shared/engine/application-tools.js";
import type { RouteContext } from "../../http/router.js";
import { registerApplicationRoot } from "../../engines/application-tools/sessions.js";
import { createCodexApplicationEngine } from "../../engines/application-tools/codex.js";
import type { CodexConnection } from "../../engines/codex-transport.js";
import type { BotRepository } from "../repository.js";
import { BotChatService } from "./chat-service.js";
import { BotChatWorker } from "./chat-worker.js";
import { botWorkspaceBrowserRoutes } from "./browser-routes.js";
import type { BotChatContextPort } from "./chat-context.js";
import type { ApplicationRuntimePort } from "../../engines/application-tools/runtime-port.js";

export function createBotWorkspaceFeature(options: {
  stateRoot: string;
  version: string;
  connection: CodexConnection;
  store: BotRepository;
  owner(context: RouteContext): string;
  engine?: (bot: BotConfig) => ApplicationToolEngine;
  chatContext?: BotChatContextPort;
  runtimes?: ApplicationRuntimePort;
}) {
  const root = join(options.stateRoot, "bots", "human"),
    directory = (id: string) => join(root, id),
    service = new BotChatService(
      options.store,
      options.chatContext,
      options.runtimes
        ? async (owner, bot) => {
            try {
              return await options.runtimes!.resolve(owner, bot, "bots");
            } catch {
              throw new BotError("runtimeSelectionUnavailable", 409);
            }
          }
        : undefined,
    ),
    worker = new BotChatWorker(
      options.store,
      options.engine ??
        ((bot) =>
          options.runtimes
            ? options.runtimes.engine(bot.owner, bot, directory(bot.id), "bot-chat", bot.id)
            : createCodexApplicationEngine({
                connection: options.connection,
                scratchDirectory: directory(bot.id),
                version: options.version,
                purpose: "bot-chat",
                ...(bot.model ? { model: bot.model } : {}),
                effort: bot.effort ?? "",
                timeoutMs: 180000,
              })),
      directory,
      options.chatContext,
    );
  registerApplicationRoot(root);
  let closed = false;
  const routes = botWorkspaceBrowserRoutes({
    store: options.store,
    owner: options.owner,
    closed: () => closed,
    service,
    worker,
  });
  return {
    routes,
    start: () => worker.start(),
    async close() {
      closed = true;
      await worker.close();
    },
  };
}
