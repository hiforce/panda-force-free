import { systemConnectorsPath } from "../../shared/connectors/contracts.js";
import { matchesCookieMutationOrigin } from "../auth/origin.js";
import { readJsonBody } from "../http/body.js";
import { respondJson } from "../http/respond.js";
import type { Route, RouteContext } from "../http/router.js";
import type { ConnectorPrincipal } from "./ports.js";
import { ConnectorError } from "./errors.js";
import { connectorFailure } from "./routes.js";
import type { ProjectGitCheckouts } from "./project-git-checkouts.js";

const root = systemConnectorsPath + "/projects";
const pattern = new RegExp("^" + root + "/([^/]+)/git(?:/(jobs|bindings|repositories)(?:/([a-f0-9-]+))?)?$");
export function projectGitRoutes(
  service: ProjectGitCheckouts,
  principal: (context: RouteContext) => ConnectorPrincipal,
): Route[] {
  return [
    {
      path: (path) => pattern.test(path),
      method: ["GET", "POST", "DELETE"],
      onError: connectorFailure,
      async handler(context) {
        const actor = principal(context),
          method = context.req.method;
        if (!actor.administrator || (method !== "GET" && !matchesCookieMutationOrigin(context.req)))
          throw new ConnectorError("forbidden");
        if (context.url.search) throw new ConnectorError("invalidInput");
        const match = pattern.exec(context.url.pathname);
        if (!match) throw new ConnectorError("notFound");
        let project: string;
        try {
          project = decodeURIComponent(match[1]!);
        } catch {
          throw new ConnectorError("invalidInput");
        }
        const category = match[2],
          id = match[3],
          headers = { "Cache-Control": "no-store" };
        if (category === "repositories" && !id && method === "GET")
          return respondJson(context.res, 200, await service.repositories(actor, project), headers);
        if (category === "repositories" && id && method === "DELETE")
          return respondJson(context.res, 200, await service.forgetRepository(actor, project, id), headers);
        if (method === "GET" && !category)
          return respondJson(context.res, 200, await service.catalog(actor, project), headers);
        if (method === "GET" && category === "jobs" && id)
          return respondJson(context.res, 200, await service.status(actor, project, id), headers);
        if (method === "GET") throw new ConnectorError("notFound");
        const input = await readJsonBody(context.req, 8192);
        if (method === "POST" && !category)
          return respondJson(context.res, 202, await service.start(actor, project, input), headers);
        if (method === "DELETE" && category === "bindings" && id) {
          if (Object.keys(input).some((key) => key !== "revision")) throw new ConnectorError("invalidInput");
          return respondJson(context.res, 200, await service.remove(actor, project, id, input.revision), headers);
        }
        throw new ConnectorError("invalidInput");
      },
    },
  ];
}
