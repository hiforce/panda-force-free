import { BotError, botTaskInput } from "../../shared/bots/contracts.js";
import { respondJson } from "../http/respond.js";
import { executeMatchedRoute, type RouteContext } from "../http/router.js";
import { botTaskHttpError, readBotTaskBody, requireBotOpen } from "./http-policy.js";
import type { BotRepository } from "./repository.js";
import type { BotWorker } from "./worker.js";

export function createExternalBotTaskHandler(
  store: BotRepository,
  worker: Pick<BotWorker, "interrupt" | "tick">,
  closed: () => boolean,
  admission?: import("../security/control/admission.js").Admission,
) {
  const requireOpen = requireBotOpen(closed);
  return async (context: RouteContext) => {
    if (!context.url.pathname.startsWith("/api/v1/bots/")) return false;
    await executeMatchedRoute(
      {
        guards: [requireOpen],
        onError: botTaskHttpError,
        async handler(context) {
          const authorization = context.req.headers.authorization ?? "",
            grant = await store.authenticate(authorization.startsWith("Bearer ") ? authorization.slice(7) : "");
          const match =
            /^\/api\/v1\/bots\/([a-z][a-z0-9_-]{1,63})\/tasks(?:\/(delete|[a-f0-9-]+)(?:\/(cancel))?)?$/.exec(
              context.url.pathname,
            );
          if (!match) throw new BotError("notFound", 404);
          const bot = await store.bot(grant.owner, match[1]!);
          if (!grant.botIds.includes(bot.id)) throw new BotError("forbidden", 403);
          if (context.req.method === "POST" && match[2] === "delete" && !match[3]) {
            const result = await store.bulkDelete(grant.owner, await readBotTaskBody(context), bot.id);
            for (const id of result.interrupted) worker.interrupt(id);
            respondJson(context.res, 200, result);
            return;
          }
          if (context.req.method === "POST" && !match[2]) {
            if (admission)
              try {
                await admission.assert({ owner: grant.owner, botId: bot.id, runtimeId: bot.runtimeId });
              } catch {
                throw new BotError("forbidden", 403);
              }
            const idem = context.req.headers["idempotency-key"];
            if (typeof idem !== "string") throw new BotError("idempotencyKeyRequired");
            const result = await store.submit(bot, botTaskInput(await readBotTaskBody(context)), idem);
            respondJson(context.res, result.duplicate ? 200 : 202, {
              task: result.task,
              duplicate: result.duplicate,
            });
            worker.tick();
            return;
          }
          if (context.req.method === "POST" && match[2] && match[3] === "cancel") {
            const current = await store.task(grant.owner, match[2]);
            if (current.botId !== bot.id) throw new BotError("notFound", 404);
            if (Object.keys(await readBotTaskBody(context)).length) throw new BotError("invalidInput");
            const task = await store.lifecycle(grant.owner, current.id, "cancel");
            worker.interrupt(task.id);
            respondJson(context.res, 200, { task });
            return;
          }
          if (context.req.method === "GET" && match[2] && !match[3]) {
            const task = await store.task(grant.owner, match[2]);
            if (task.botId !== bot.id) throw new BotError("notFound", 404);
            respondJson(context.res, 200, { task });
            return;
          }
          throw new BotError("methodNotAllowed", 405);
        },
      },
      context,
    );
    return true;
  };
}
