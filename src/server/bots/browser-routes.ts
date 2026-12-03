import { BotError, type BotConfig } from "../../shared/bots/contracts.js";
import type { RouteContext } from "../http/router.js";
import { respondJson } from "../http/respond.js";
import { botBrowserRoute, botTaskHttpError, readBotTaskBody } from "./http-policy.js";
import { botQueueQuery } from "./queue-query.js";
import type { BotRepository } from "./repository.js";
import { botBrowserTaskHandler } from "./task-routes.js";
import type { BotWorker } from "./worker.js";

type BotAction = (context: RouteContext, owner: string) => Promise<void>;

function sendAvatar(context: RouteContext, bytes: Uint8Array, digest: string) {
  const etag = '"' + digest + '"';
  context.res.setHeader("Content-Type", "image/webp");
  context.res.setHeader("X-Content-Type-Options", "nosniff");
  context.res.setHeader("Cache-Control", "private, no-cache");
  context.res.setHeader("Vary", "Cookie, Authorization");
  context.res.setHeader("ETag", etag);
  if (context.req.headers["if-none-match"] === etag) {
    context.res.writeHead(304);
    context.res.end();
  } else {
    context.res.writeHead(200);
    context.res.end(bytes);
  }
}

export function botBrowserRoutes(options: {
  store: BotRepository;
  worker: Pick<BotWorker, "interrupt" | "tick">;
  closed(): boolean;
  owner(context: RouteContext): string;
  configureAssistant(owner: string, value: Record<string, unknown>, id?: string): Promise<BotConfig>;
}) {
  const { store, configureAssistant } = options;
  // A reserved path can still fall through to Bot lookup for methods it does not handle.
  const overview = new Map<string, BotAction>([
    [
      "GET /api/bots",
      async ({ res }, owner) => {
        respondJson(res, 200, {
          bots: await store.bots(owner),
          tasks: await store.tasks(owner),
          keys: await store.keys(owner),
        });
      },
    ],
    [
      "POST /api/bots",
      async (context, owner) => {
        respondJson(context.res, 201, { bot: await configureAssistant(owner, await readBotTaskBody(context)) });
      },
    ],
    [
      "GET /api/bots/catalog",
      async ({ res }, owner) => {
        respondJson(res, 200, { bots: await store.bots(owner), keys: await store.keys(owner) });
      },
    ],
    [
      "GET /api/bots/queue",
      async ({ res, url }, owner) => {
        respondJson(res, 200, {
          bots: (await store.bots(owner)).map((bot) => ({
            id: bot.id,
            name: bot.name,
            active: bot.active,
            avatar: bot.avatar,
            role: bot.persona?.role,
          })),
          ...(await store.queue(owner, botQueueQuery(url.searchParams))),
        });
      },
    ],
    [
      "GET /api/bots/retention",
      async ({ res }, owner) => {
        respondJson(res, 200, await store.retention(owner));
      },
    ],
    [
      "POST /api/bots/retention",
      async (context, owner) => {
        respondJson(context.res, 200, await store.setRetention(owner, (await readBotTaskBody(context)).days));
      },
    ],
    [
      "POST /api/bots/keys",
      async (context, owner) => {
        respondJson(context.res, 201, await store.issue(owner, await readBotTaskBody(context)));
      },
    ],
  ]);
  const task = botBrowserTaskHandler(store, options.worker);
  return [
    botBrowserRoute(
      {
        path: (path) => path === "/api/bots" || path.startsWith("/api/bots/"),
        method: ["GET", "POST", "PATCH", "DELETE"],
        onError: botTaskHttpError,
        async handler(context, owner) {
          const { pathname } = context.url;
          const { method } = context.req;
          const action = overview.get(method + " " + pathname);
          if (action) return action(context, owner);
          if (pathname === "/api/bots/retention") throw new BotError("methodNotAllowed", 405);
          const avatar = /^\/api\/bots\/avatars\/([a-f0-9]{64})$/.exec(pathname);
          if (avatar && method === "GET")
            return sendAvatar(context, await store.avatars.read(owner, avatar[1]!), avatar[1]!);
          const key = /^\/api\/bots\/keys\/([^/]+)$/.exec(pathname);
          if (key && method === "DELETE") {
            await store.revoke(owner, key[1]!);
            return respondJson(context.res, 200, { ok: true });
          }
          const bot = /^\/api\/bots\/([^/]+)$/.exec(pathname);
          if (bot && method === "GET") return respondJson(context.res, 200, { bot: await store.bot(owner, bot[1]!) });
          if (bot && method === "DELETE") return respondJson(context.res, 200, await store.deleteBot(owner, bot[1]!));
          if (bot && method === "PATCH")
            return respondJson(context.res, 200, {
              bot: await configureAssistant(owner, await readBotTaskBody(context), bot[1]!),
            });
          return task(context, owner);
        },
      },
      options,
    ),
  ];
}
