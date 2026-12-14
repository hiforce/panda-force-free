import type { GitAccessStore } from "./git-access.js";
import { parseGitEndpoint } from "./git-settings.js";
import { systemConnectorsPath } from "../../shared/connectors/contracts.js";
import { matchesCookieMutationOrigin } from "../auth/origin.js";
import { readJsonBody, RequestBodyError } from "../http/body.js";
import { respondJson } from "../http/respond.js";
import type { Route, RouteContext } from "../http/router.js";
import type { ConnectorPrincipal } from "./ports.js";
import { ConnectorError } from "./errors.js";
import type { SystemConnectorRegistry } from "./registry.js";

const headers = { "Cache-Control": "no-store" };
const root = systemConnectorsPath;
export function connectorFailure(context: RouteContext, error: unknown) {
  const known =
    error instanceof ConnectorError
      ? error
      : error instanceof RequestBodyError
        ? new ConnectorError("invalidInput", error.status)
        : new ConnectorError("unavailable");
  if (known.status === 403) console.warn("[connector-denied]", known.code);
  const messageId = "connectors.error" + known.code[0]!.toUpperCase() + known.code.slice(1);
  respondJson(context.res, known.status, { error: { code: known.code, messageId } }, headers);
}
export function systemConnectorRoutes(
  registry: SystemConnectorRegistry,
  principal: (context: RouteContext) => ConnectorPrincipal,
  observeHost?: (repository: unknown) => Promise<{ hostKey: string; fingerprint: string }>,
  access?: GitAccessStore,
): Route[] {
  return [
    {
      path: (path) =>
        path === root ||
        path === root + "/git-access" ||
        path === root + "/ssh-host-key" ||
        path === root + "/container-ssh-key" ||
        new RegExp("^" + root + "/[a-f0-9-]+(?:/(?:test|enabled))?$").test(path),
      method: ["GET", "POST", "PATCH", "DELETE"],
      onError: connectorFailure,
      async handler(context) {
        const actor = principal(context);
        if (!actor.administrator) throw new ConnectorError("forbidden");
        if (!matchesCookieMutationOrigin(context.req)) throw new ConnectorError("originMismatch", 403);
        if (context.url.search) throw new ConnectorError("invalidInput");
        const method = context.req.method,
          suffix = context.url.pathname.slice(root.length).split("/").filter(Boolean);
        if (suffix[0] === "git-access" && access) {
          if (method === "GET") return respondJson(context.res, 200, await access.read(), headers);
          if (method === "PATCH")
            return respondJson(context.res, 200, await access.save(await readJsonBody(context.req, 65536)), headers);
          if (method === "POST") {
            const target = parseGitEndpoint((await readJsonBody(context.req, 4096)).repository);
            await access.address(target, true);
            return respondJson(context.res, 200, { endpoint: target.host + ":" + target.port }, headers);
          }
          throw new ConnectorError("invalidInput");
        }
        if (suffix[0] === "container-ssh-key") {
          if (method === "POST") {
            const input = await readJsonBody(context.req, 1024);
            if (Object.keys(input).length) throw new ConnectorError("invalidInput");
          } else if (method !== "GET") throw new ConnectorError("invalidInput");
          return respondJson(context.res, 200, { key: await registry.gitPublicKey(actor, method === "POST") }, headers);
        }
        if (method === "GET" && suffix.length === 0) {
          return respondJson(context.res, 200, await registry.catalog(actor), headers);
        }
        if (method === "GET") throw new ConnectorError("notFound");
        const input = await readJsonBody(context.req, 65536);
        if (method === "POST" && suffix.length === 1 && suffix[0] === "ssh-host-key" && observeHost) {
          if (Object.keys(input).some((key) => key !== "repository")) throw new ConnectorError("invalidInput");
          return respondJson(context.res, 200, await observeHost(input.repository), headers);
        }
        if (method === "POST" && !suffix.length) {
          return respondJson(context.res, 201, await registry.save(actor, input), headers);
        }
        const [id, action] = suffix;
        if (method === "PATCH" && id && !action) {
          if (input.id !== id) throw new ConnectorError("invalidInput");
          return respondJson(context.res, 200, await registry.save(actor, input), headers);
        }
        if (method === "POST" && id && action === "test") {
          if (Object.keys(input).some((key) => key !== "revision")) throw new ConnectorError("invalidInput");
          return respondJson(context.res, 200, await registry.test(actor, id, input.revision), headers);
        }
        if (method === "PATCH" && id && action === "enabled") {
          if (Object.keys(input).some((key) => !["revision", "enabled"].includes(key)))
            throw new ConnectorError("invalidInput");
          return respondJson(
            context.res,
            200,
            await registry.setEnabled(actor, id, input.revision, input.enabled),
            headers,
          );
        }
        if (method === "DELETE" && id && !action) {
          if (Object.keys(input).some((key) => key !== "revision")) throw new ConnectorError("invalidInput");
          await registry.remove(actor, id, input.revision);
          return respondJson(context.res, 200, { removed: true }, headers);
        }
        throw new ConnectorError("invalidInput");
      },
    },
  ];
}
