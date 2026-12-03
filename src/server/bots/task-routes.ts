import { botHasCallbackDecision } from "../../shared/bots/actions.js";
import { BotError, type BotReviewAnswer } from "../../shared/bots/contracts.js";
import { respondJson } from "../http/respond.js";
import type { RouteContext } from "../http/router.js";
import { readBotTaskBody } from "./http-policy.js";
import type { BotRepository } from "./repository.js";
import type { BotWorker } from "./worker.js";

type TaskWorker = Pick<BotWorker, "interrupt" | "tick">;

async function updateTask(
  context: RouteContext,
  owner: string,
  id: string,
  action: string | undefined,
  store: BotRepository,
  worker: TaskWorker,
) {
  const value = await readBotTaskBody(context);
  switch (action) {
    case "cancel":
    case "suspend":
    case "resume": {
      if (Object.keys(value).length) throw new BotError("invalidInput");
      const task = await store.lifecycle(owner, id, action);
      if (action === "resume") worker.tick();
      else worker.interrupt(task.id);
      return respondJson(context.res, 200, { task });
    }
    case "retry": {
      if (value.confirm !== true) throw new BotError("confirmationRequired");
      const current = await store.task(owner, id);
      if (!["callback_failed", "callback_unknown"].includes(current.status)) throw new BotError("invalidState", 409);
      if (!current.decision || !botHasCallbackDecision(current)) throw new BotError("invalidAction", 409);
      respondJson(context.res, 200, { task: await store.review(owner, current.id, current.decision) });
      worker.tick();
      return;
    }
    case "review": {
      const legacy = Object.keys(value).length === 1 && ["keep", "discard"].includes(String(value.decision));
      const decision = legacy ? String(value.decision) : (value as unknown as BotReviewAnswer);
      respondJson(context.res, 200, { task: await store.review(owner, id, decision) });
      worker.tick();
      return;
    }
    default:
      throw new BotError("invalidInput");
  }
}

export function botBrowserTaskHandler(store: BotRepository, worker: TaskWorker) {
  return async (context: RouteContext, owner: string) => {
    const { pathname } = context.url;
    const { method } = context.req;
    if (method === "POST") {
      if (pathname === "/api/bots/tasks/delete") {
        const result = await store.bulkDelete(owner, await readBotTaskBody(context));
        for (const id of result.interrupted) worker.interrupt(id);
        return respondJson(context.res, 200, result);
      }
      if (pathname === "/api/bots/tasks/retry-failed") {
        const result = await store.retryFailed(owner, await readBotTaskBody(context));
        worker.tick();
        return respondJson(context.res, 200, result);
      }
    }
    const task = /^\/api\/bots\/tasks\/([^/]+)(?:\/(review|retry|cancel|suspend|resume))?$/.exec(pathname);
    if (!task) throw new BotError("notFound", 404);
    const id = task[1]!;
    if (method === "GET") {
      return respondJson(context.res, 200, {
        task: await store.task(owner, id),
        events: await store.events(owner, id),
      });
    }
    if (method === "DELETE" && !task[2]) {
      await store.deleteTask(owner, id);
      return respondJson(context.res, 200, { ok: true });
    }
    if (method === "POST") return updateTask(context, owner, id, task[2], store, worker);
    throw new BotError("notFound", 404);
  };
}
