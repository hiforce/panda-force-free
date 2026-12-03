import { BotError } from "../../../shared/bots/contracts.js";
import { readJsonBody } from "../../http/body.js";
import { respondJson } from "../../http/respond.js";
import type { RouteContext } from "../../http/router.js";
import { requestLocale } from "../../i18n/request-locale.js";
import { botBrowserRoute, botServiceHttpError } from "../http-policy.js";
import type { BotRepository } from "../repository.js";
import type { BotChatService } from "./chat-service.js";
import type { BotChatWorker } from "./chat-worker.js";
import { botWorkspaceOverview } from "./overview.js";

const chatPath = /^\/api\/bots\/([a-f0-9-]{36})\/chat(?:\/(clear|cleanup\/retry))?$/;

async function readChanges(service: BotChatService, owner: string, botId: string, query: URLSearchParams) {
  const before = query.get("before");
  const value = before === null ? undefined : Number(before);
  if (value !== undefined && (!Number.isSafeInteger(value) || value < 1)) throw new BotError("invalidInput");
  const since = query.get("since") ?? undefined;
  if (since && since.length > 160) throw new BotError("invalidInput");
  return service.changes(owner, botId, since, value);
}

export function botWorkspaceBrowserRoutes(options: {
  store: BotRepository;
  service: BotChatService;
  worker: BotChatWorker;
  owner(context: RouteContext): string;
  closed(): boolean;
}) {
  const { service, store, worker } = options;
  return [
    botBrowserRoute(
      {
        path: (path) => path === "/api/bots/workspace" || path === "/api/bots/navigation" || chatPath.test(path),
        method: ["GET", "POST"],
        onError: botServiceHttpError("unavailable"),
        async handler({ req, res, url }, owner) {
          const { method } = req;
          if (method === "GET" && url.pathname === "/api/bots/workspace")
            return respondJson(res, 200, await botWorkspaceOverview(store, owner));
          if (method === "GET" && url.pathname === "/api/bots/navigation") {
            const bots = (await store.bots(owner)).map(({ id, name, avatar }) => ({ id, name, avatar }));
            return respondJson(res, 200, { bots });
          }
          const chat = chatPath.exec(url.pathname);
          if (!chat) throw new BotError("methodNotAllowed", 405);
          const botId = chat[1]!;
          const action = chat[2];
          if (method === "GET" && !action) {
            return respondJson(res, 200, await readChanges(service, owner, botId, url.searchParams));
          }
          if (method !== "POST") throw new BotError("methodNotAllowed", 405);
          const value = await readJsonBody(req, 150000);
          if (action === "cleanup/retry") {
            if (Object.keys(value).length) throw new BotError("invalidInput");
            await worker.retryCleanup(owner, botId);
            return respondJson(res, 200, { ok: true });
          }
          const result =
            action === "clear"
              ? await service.clear(owner, botId, value)
              : await service.send(owner, botId, value, requestLocale(req));
          if (action === "clear") worker.interrupt(owner, botId);
          void worker.tick();
          respondJson(res, result.duplicate ? 200 : 202, result);
        },
      },
      options,
    ),
  ];
}
