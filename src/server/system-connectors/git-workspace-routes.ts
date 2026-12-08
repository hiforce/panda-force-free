import { systemConnectorsPath } from "../../shared/connectors/contracts.js";
import { matchesCookieMutationOrigin } from "../auth/origin.js";
import { readJsonBody } from "../http/body.js";
import { respondJson } from "../http/respond.js";
import type { Route, RouteContext } from "../http/router.js";
import type { ConnectorPrincipal } from "./ports.js";
import { ConnectorError } from "./errors.js";
import { connectorFailure } from "./routes.js";
import type { createGitWorkspaceFeature } from "./git-workspace-feature.js";

const root = systemConnectorsPath + "/git-workspaces";
export function gitWorkspaceRoutes(
  feature: Awaited<ReturnType<typeof createGitWorkspaceFeature>>,
  principal: (context: RouteContext) => ConnectorPrincipal,
): Route[] {
  return [
    {
      path: (path) =>
        path === root || path === root + "/inspect" || new RegExp("^" + root + "/[a-f0-9]{64}$").test(path),
      method: ["GET", "POST", "DELETE"],
      onError: connectorFailure,
      async handler(context) {
        const actor = principal(context);
        const method = context.req.method;
        if (!actor.administrator || (method !== "GET" && !matchesCookieMutationOrigin(context.req)))
          throw new ConnectorError("forbidden");
        if (context.url.search) throw new ConnectorError("invalidInput");
        const headers = { "Cache-Control": "no-store" };
        const suffix = context.url.pathname.slice(root.length);
        if (method === "GET" && !suffix)
          return respondJson(
            context.res,
            200,
            {
              available: feature.available,
              bindings: await feature.bindings.list(actor),
            },
            headers,
          );
        if (method === "GET") throw new ConnectorError("notFound");
        const input = await readJsonBody(context.req, 8192);
        if (method === "POST" && suffix === "/inspect") {
          if (Object.keys(input).some((key) => key !== "workspace")) throw new ConnectorError("invalidInput");
          return respondJson(context.res, 200, await feature.bindings.inspect(actor, input.workspace), headers);
        }
        if (method === "POST" && !suffix) {
          if (!feature.available) throw new ConnectorError("unavailable");
          return respondJson(context.res, 201, await feature.bindings.bind(actor, input), headers);
        }
        if (method === "DELETE" && /^\/[a-f0-9]{64}$/.test(suffix)) {
          if (Object.keys(input).some((key) => key !== "revision")) throw new ConnectorError("invalidInput");
          return respondJson(
            context.res,
            200,
            await feature.bindings.remove(actor, suffix.slice(1), input.revision),
            headers,
          );
        }
        throw new ConnectorError("invalidInput");
      },
    },
  ];
}
