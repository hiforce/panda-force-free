import type { Route, RouteContext } from "../../http/router.js";
import type { OwnedRoute } from "../../http/route-policy.js";
import { readJsonBody } from "../../http/body.js";
import { respondJson } from "../../http/respond.js";
import { withTemplateManagementPolicy } from "./protect.js";
import type { SourceTemplateImport } from "../sources/import.js";

export function sourceTemplateImportRoutes(
  service: SourceTemplateImport,
  owner: (context: RouteContext) => string,
): Route[] {
  const routes = ["review", "install"].map((action): OwnedRoute => ({
    path: `/api/templates/from-source/${action}`,
    method: "POST",
    handler: async ({ req, res }, actor) => {
      const input = await readJsonBody(req, 128 * 1024);
      respondJson(
        res,
        action === "install" ? 201 : 200,
        await (action === "install" ? service.install(actor, input) : service.review(actor, input)),
      );
    },
  }));
  return withTemplateManagementPolicy(routes, owner);
}
