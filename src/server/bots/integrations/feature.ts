import type { BotRepository } from "../repository.js";
import type { RouteContext } from "../../http/router.js";
import { BotConnections } from "./connections.js";
import { BotIntegrations } from "./configuration.js";
import { BotProviders } from "./providers.js";
import type { BotIntegrationSourcePorts } from "./collection.js";
import { BotIntegrationWorker } from "./worker.js";
import { BotIntegrationChannel } from "./channel.js";
import { botIntegrationBrowserRoutes } from "./browser-routes.js";

export function createBotIntegrationFeature(options: {
  stateRoot: string;
  store: BotRepository;
  owner(context: RouteContext): string;
  wakeTasks(): void;
  providers?: BotProviders;
  sources?: BotIntegrationSourcePorts;
}) {
  const connections = options.providers?.connections ?? new BotConnections(options.store.workspace, options.stateRoot),
    providers = options.providers ?? new BotProviders(connections),
    integrations = new BotIntegrations(options.store, connections),
    worker = new BotIntegrationWorker(options.store, integrations, providers, options.wakeTasks, options.sources),
    channel = new BotIntegrationChannel(integrations);
  let closed = false;
  const routes = botIntegrationBrowserRoutes(
    { store: options.store, connections, providers, integrations, worker, channel },
    { owner: options.owner, closed: () => closed },
  );
  return {
    routes,
    worker,
    start: () => worker.start(),
    async close() {
      closed = true;
      await worker.close();
    },
  };
}
