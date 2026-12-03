import { parseJson, type Route, type RouteContext } from "../../http/router.js";
import type { OwnedRoute } from "../../http/route-policy.js";
import { respondJson } from "../../http/respond.js";
import { templateObject } from "../../../shared/templates/portable/validation.js";
import { withTemplateManagementPolicy } from "./protect.js";
import { PortableRegistryError } from "../portable/errors.js";
import type { TemplateDraftAuthoringPort } from "../authoring/service.js";
export function templateDraftRoutes(
  service: TemplateDraftAuthoringPort,
  owner: (context: RouteContext) => string,
): Route[] {
  const bodyLimit = 3 * 1024 * 1024 + 16384;
  const routes: OwnedRoute[] = [
    {
      path: "/api/template-drafts",
      method: ["GET", "POST", "PUT", "DELETE"],
      guards: [
        ({ url }) => {
          if ([...url.searchParams].length) throw new PortableRegistryError("invalidInput");
        },
        parseJson(bodyLimit, ["POST", "PUT", "DELETE"]),
      ],
      handler: async ({ req, res, json }, actor) => {
        if (req.method === "GET") return respondJson(res, 200, await service.list(actor));
        const kind = req.method === "POST" ? "create" : req.method === "PUT" ? "save" : "remove";
        respondJson(res, kind === "create" ? 201 : 200, await service.execute(actor, kind, json!));
      },
    },
    {
      path: "/api/template-drafts/detail",
      method: "GET",
      handler: async ({ res, url }, actor) => {
        if ([...url.searchParams.keys()].some((key) => key !== "id") || url.searchParams.getAll("id").length !== 1)
          throw new PortableRegistryError("invalidInput");
        respondJson(res, 200, await service.detail(actor, url.searchParams.get("id")!));
      },
    },
    {
      path: "/api/template-drafts/fork",
      method: "POST",
      guards: [parseJson(bodyLimit)],
      handler: async ({ res, json }, actor) => respondJson(res, 201, await service.execute(actor, "fork", json!)),
    },
    {
      path: "/api/template-drafts/review",
      method: "POST",
      guards: [parseJson(4096)],
      handler: async ({ json, res }, actor) => {
        const input = templateObject(json!, ["id", "revision", "digest"]);
        respondJson(
          res,
          200,
          await service.review(actor, input.id as string, input.revision as number, input.digest as string),
        );
      },
    },
    {
      path: "/api/template-drafts/publish",
      method: "POST",
      guards: [parseJson(16384)],
      handler: async ({ json, res }, actor) => {
        const input = templateObject(json!, ["id", "revision", "digest", "approval"]);
        respondJson(
          res,
          201,
          await service.publish(
            actor,
            input.id as string,
            input.revision as number,
            input.digest as string,
            input.approval,
          ),
        );
      },
    },
  ];
  return withTemplateManagementPolicy(routes, owner);
}
