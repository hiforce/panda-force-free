import { BotError } from "../../../shared/bots/contracts.js";
import type { SupportedLocale } from "../../../shared/i18n/contracts.js";
import { readJsonBody } from "../../http/body.js";
import { respondJson } from "../../http/respond.js";
import type { RouteContext } from "../../http/router.js";
import { requestLocale } from "../../i18n/request-locale.js";
import { botBrowserRoute, botServiceHttpError } from "../http-policy.js";
import type { BotRepository } from "../repository.js";
import type { BotIntegrationChannel } from "./channel.js";
import type { BotIntegrations } from "./configuration.js";
import type { BotConnections } from "./connections.js";
import type { BotIntegrationDelivery } from "./delivery-records.js";
import type { BotProviders } from "./providers.js";
import type { BotIntegrationWorker } from "./worker.js";

const connectionPath = /^\/api\/bots\/connections\/([a-f0-9-]{36})(\/test)?$/;
const integrationPath =
  /^\/api\/bots\/([a-f0-9-]{36})\/integrations(?:\/([a-f0-9-]{36})(?:\/(runs|channel|deliveries)(?:\/([^/]+)(?:\/(cancel|send|retry|reconcile))?)?)?)?$/;

interface IntegrationServices {
  store: BotRepository;
  connections: BotConnections;
  integrations: BotIntegrations;
  providers: BotProviders;
  worker: BotIntegrationWorker;
  channel: BotIntegrationChannel;
}

interface IntegrationRequest {
  context: RouteContext;
  owner: string;
  botId: string;
  integrationId: string;
  id?: string;
  before?: string;
  action?: string;
}
const methodNotAllowed = () => new BotError("methodNotAllowed", 405);

async function connectionsRequest(
  { req, url }: RouteContext,
  owner: string,
  connections: BotConnections,
  providers: BotProviders,
  signal: AbortSignal,
) {
  if (url.pathname === "/api/bots/connections") {
    if (req.method === "GET") return { connections: await connections.list(owner) };
    if (req.method === "POST") return { connection: await connections.save(owner, await readJsonBody(req, 48000)) };
    throw methodNotAllowed();
  }
  const match = connectionPath.exec(url.pathname)!;
  const id = match[1]!;
  if (req.method === "POST" && match[2]) return { connection: await providers.verify(owner, id, signal) };
  if (req.method === "DELETE" && !match[2]) {
    await connections.remove(owner, id);
    return { ok: true };
  }
  throw methodNotAllowed();
}

async function runsRequest(
  { context: { req }, owner, botId, integrationId, id, action, before }: IntegrationRequest,
  runs: BotIntegrationWorker["runs"],
) {
  if (req.method === "GET" && !id) return runs.list(owner, botId, integrationId, before);
  if (req.method === "GET" && id && !action) {
    const row = await runs.row(owner, botId, integrationId, id);
    return {
      run: row.data.view,
      ...(row.data.view.preview ? { items: row.data.items, limited: row.data.limited } : {}),
    };
  }
  if (req.method === "POST" && !id) return runs.manual(owner, botId, integrationId, await readJsonBody(req, 2000));
  if (req.method === "POST" && id && action === "cancel")
    return { run: await runs.cancel(owner, botId, integrationId, id) };
  throw methodNotAllowed();
}

async function channelRequest(
  { context: { req }, owner, botId, integrationId, id, action, before }: IntegrationRequest,
  channel: BotIntegrationChannel,
) {
  if (req.method === "GET" && !id) return channel.list(owner, botId, integrationId, before);
  if (req.method === "POST" && id && action === "send")
    return channel.send(owner, botId, integrationId, id, await readJsonBody(req, 48000));
  throw methodNotAllowed();
}

async function deliveriesRequest(
  { context: { req }, owner, botId, integrationId, id, before, action }: IntegrationRequest,
  { integrations, store, worker }: IntegrationServices,
  signal: AbortSignal,
) {
  await integrations.row(owner, botId, integrationId);
  if (req.method === "GET" && !id) {
    const rows = await store.workspace.list<BotIntegrationDelivery>(owner, "delivery", {
      botId,
      prefix: integrationId + ":",
      descending: true,
      limit: 51,
      liveAt: Date.now(),
      ...(before ? { before } : {}),
    });
    return {
      deliveries: rows.slice(0, 50).map((r) => ({
        id: r.id,
        kind: r.data.kind,
        state: r.state,
        failure: r.data.failure,
        receipt: r.data.receipt,
        dispatchedAt: r.data.dispatchedAt,
      })),
      next: rows.length > 50 ? rows[49]!.id : null,
    };
  }
  if (req.method === "POST" && id && (action === "retry" || action === "reconcile")) {
    const row = await store.workspace.get<BotIntegrationDelivery>(owner, { kind: "delivery", id });
    if (row?.botId !== botId || row.data.integrationId !== integrationId) throw new BotError("notFound", 404);
    if (action === "reconcile") return worker.outbox.reconcile(owner, botId, id, signal);
    await worker.outbox.retry(owner, botId, id);
    return { ok: true };
  }
  throw methodNotAllowed();
}

async function integrationRequest(
  context: RouteContext,
  owner: string,
  services: IntegrationServices,
  signal: AbortSignal,
) {
  const match = integrationPath.exec(context.url.pathname)!;
  const botId = match[1]!;
  const integrationId = match[2];
  const id = match[4] ? decodeURIComponent(match[4]) : undefined;
  const before = context.url.searchParams.get("before") ?? undefined;
  if ((before && before.length > 191) || (id && id.length > 191)) throw new BotError("invalidInput");
  await services.integrations.bot(owner, botId);
  const { req } = context;
  if (!integrationId) {
    if (req.method === "GET") {
      return {
        integrations: await services.integrations.list(owner, botId),
        connections: await services.connections.list(owner),
      };
    }
    if (req.method === "POST") {
      return {
        integration: await services.integrations.save(
          owner,
          botId,
          await readJsonBody(req, 24000),
          requestLocale(req) as SupportedLocale,
        ),
      };
    }
    throw methodNotAllowed();
  }
  const request = { context, owner, botId, integrationId, id, before, action: match[5] };
  switch (match[3]) {
    case "runs":
      return runsRequest(request, services.worker.runs);
    case "channel":
      return channelRequest(request, services.channel);
    case "deliveries":
      return deliveriesRequest(request, services, signal);
    default:
      throw methodNotAllowed();
  }
}

export function botIntegrationBrowserRoutes(
  services: IntegrationServices,
  options: {
    closed(): boolean;
    owner(context: RouteContext): string;
  },
) {
  return [
    botBrowserRoute(
      {
        path: (path) => path === "/api/bots/connections" || connectionPath.test(path) || integrationPath.test(path),
        method: ["GET", "POST", "DELETE"],
        onError: botServiceHttpError("integrationUnavailable"),
        async handler(context, owner) {
          const signal = AbortSignal.timeout(20000);
          const result =
            context.url.pathname === "/api/bots/connections" ||
            context.url.pathname.startsWith("/api/bots/connections/")
              ? await connectionsRequest(context, owner, services.connections, services.providers, signal)
              : await integrationRequest(context, owner, services, signal);
          if (context.req.method !== "GET") void services.worker.tick();
          respondJson(context.res, 200, result);
        },
      },
      options,
    ),
  ];
}
