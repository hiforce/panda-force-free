import { parseJson, type Route, type RouteContext, type RouteGuard } from "../../http/router.js";
import { respondJson } from "../../http/respond.js";
import type { CreationService } from "../service.js";
import { CreationError } from "../contracts.js";
import { creationNotificationPosition, creationRecord, creationText } from "../validation.js";
import { withCreationRoutePolicy } from "./protect.js";
import type { OwnedRoute } from "../../http/route-policy.js";

function creationWriteGuards(
  maximum: number,
  {
    method,
    available,
    failure = "invalidInput",
  }: {
    method?: "POST";
    available?: () => boolean;
    failure?: "invalidInput" | "unavailable";
  } = {},
): RouteGuard[] {
  return [
    ({ req, url }) => {
      if (method && req.method !== method) return;
      if (url.search || (available && !available())) throw new CreationError(failure);
    },
    parseJson(maximum, method),
  ];
}

export function creationRoutes(
  service: Pick<
    CreationService,
    "options" | "list" | "detail" | "submit" | "cancel" | "retry" | "answer" | "followUp"
  > &
    Partial<
      Pick<CreationService, "message" | "goal" | "clearHistory" | "rounds" | "notifications" | "readNotification">
    >,
  owner: (context: RouteContext) => string,
): Route[] {
  const query = (url: URL, key: string) => {
    if ([...url.searchParams.keys()].some((name) => name !== key) || url.searchParams.getAll(key).length !== 1)
      throw new CreationError("invalidInput");
    return creationText(url.searchParams.get(key));
  };
  const routes: OwnedRoute[] = [
    {
      path: "/api/document-creations/notifications",
      method: "GET",
      handler: async ({ url, res }, actor) => {
        const params = url.searchParams;
        if (
          !service.notifications ||
          [...params.keys()].some((key) => !["view", "cursor"].includes(key) || params.getAll(key).length !== 1)
        )
          throw new CreationError("invalidInput");
        const view = params.get("view"),
          cursor = params.get("cursor");
        if (view === "history") {
          const before = cursor === null ? undefined : creationNotificationPosition(cursor);
          respondJson(res, 200, await service.notifications(actor, { before }));
          return;
        }
        if ((view !== null && view !== "preview") || cursor !== null) throw new CreationError("invalidInput");
        respondJson(res, 200, await service.notifications(actor, view ?? undefined));
      },
    },
    {
      path: "/api/document-creations/notifications/read",
      method: "POST",
      guards: creationWriteGuards(4096, { available: () => !!service.readNotification }),
      handler: async ({ res, json }, actor) => {
        respondJson(res, 200, await service.readNotification!(actor, json!));
      },
    },
    {
      path: "/api/document-creations/rounds",
      method: "GET",
      handler: async ({ url, res }, actor) => {
        if (
          !service.rounds ||
          (url.searchParams.has("include") && url.searchParams.get("include") !== "details") ||
          [...url.searchParams.keys()].some((key) => !["id", "cursor", "include"].includes(key)) ||
          url.searchParams.getAll("id").length !== 1 ||
          url.searchParams.getAll("cursor").length > 1
        )
          throw new CreationError("invalidInput");
        const page = await service.rounds(
          actor,
          creationText(url.searchParams.get("id")),
          url.searchParams.has("cursor") ? creationText(url.searchParams.get("cursor"), 128) : undefined,
        );
        if (url.searchParams.has("include")) {
          const details: import("../../../shared/creation/contracts.js").CreationTaskDetail[] = [];
          for (let i = 0; i < page.ids.length; i += 3)
            details.push(...(await Promise.all(page.ids.slice(i, i + 3).map((id) => service.detail(actor, id, true)))));
          return respondJson(res, 200, { ...page, details });
        }
        respondJson(res, 200, page);
      },
    },
    {
      path: "/api/document-creations/history/clear",
      method: "POST",
      guards: creationWriteGuards(4096, { available: () => !!service.clearHistory, failure: "unavailable" }),
      handler: async ({ res, json }, actor) => {
        respondJson(res, 200, await service.clearHistory!(actor, json!));
      },
    },
    {
      path: "/api/document-creations/goal",
      method: "POST",
      guards: creationWriteGuards(96 * 1024, { available: () => !!service.goal, failure: "unavailable" }),
      handler: async ({ res, json }, actor) => {
        const value = creationRecord(json!, ["taskId", "id", "action", "objective", "runtimeId", "model", "effort"]);
        const { taskId, ...command } = value;
        respondJson(res, 200, await service.goal!(actor, creationText(taskId), command));
      },
    },
    {
      path: "/api/document-creations/message",
      method: "POST",
      guards: creationWriteGuards(128 * 1024, { available: () => !!service.message, failure: "unavailable" }),
      handler: async ({ res, json }, actor) => {
        const value = creationRecord(json!, [
          "taskId",
          "id",
          "prompt",
          "selections",
          "attachments",
          "outputType",
          "media",
          "dialogue",
          "runtimeId",
          "model",
          "effort",
          "updateGeneration",
        ]);
        const { taskId, ...input } = value;
        respondJson(res, 202, { task: await service.message!(actor, creationText(taskId), input) });
      },
    },
    {
      path: "/api/document-creations/options",
      method: "GET",
      handler: async ({ url, res }) => {
        if (url.search) throw new CreationError("invalidInput");
        respondJson(res, 200, await service.options());
      },
    },
    {
      path: "/api/document-creations",
      method: ["GET", "POST"],
      guards: creationWriteGuards(2 * 1024 * 1024, { method: "POST" }),
      handler: async ({ req, url, res, json }, actor) => {
        if (req.method === "GET") {
          const tasks = await service.list(actor, query(url, "project"));
          return respondJson(res, 200, { tasks, before: Date.now() + 1 });
        }
        respondJson(res, 202, { task: await service.submit(actor, json!) });
      },
    },
    {
      path: "/api/document-creations/follow-up",
      method: "POST",
      guards: creationWriteGuards(128 * 1024),
      handler: async ({ res, json }, actor) => {
        const input = creationRecord(json!, ["taskId", "id", "prompt"]);
        respondJson(res, 202, {
          task: await service.followUp(actor, creationText(input.taskId), { id: input.id, prompt: input.prompt }),
        });
      },
    },
    {
      path: "/api/document-creations/detail",
      method: "GET",
      handler: async ({ url, res }, actor) => {
        if (
          [...url.searchParams.keys()].some((key) => !["id", "view"].includes(key)) ||
          url.searchParams.getAll("id").length !== 1 ||
          url.searchParams.getAll("view").length > 1 ||
          (url.searchParams.has("view") && url.searchParams.get("view") !== "progress")
        )
          throw new CreationError("invalidInput");
        const started = performance.now(),
          task = await service.detail(
            actor,
            creationText(url.searchParams.get("id")),
            url.searchParams.get("view") !== "progress",
          );
        res.setHeader("server-timing", `creation-read;dur=${(performance.now() - started).toFixed(1)}`);
        respondJson(res, 200, { task });
      },
    },
    ...["cancel", "retry", "answer"].map((action): OwnedRoute => ({
      path: "/api/document-creations/" + action,
      method: "POST",
      guards: creationWriteGuards(128 * 1024),
      handler: async ({ res, json }, actor) => {
        const input = creationRecord(
            json!,
            action === "retry" ? ["id", "operationId"] : action === "answer" ? ["id", "answers"] : ["id"],
          ),
          id = creationText(input.id);
        const task =
          action === "retry"
            ? await service.retry(actor, id, creationText(input.operationId))
            : action === "answer"
              ? await service.answer(actor, id, { answers: input.answers })
              : await service.cancel(actor, id);
        respondJson(res, 200, { task });
      },
    })),
  ];
  return withCreationRoutePolicy(routes, owner);
}
