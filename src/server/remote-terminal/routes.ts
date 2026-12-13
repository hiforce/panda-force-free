import {
  REMOTE_PROJECT_PATH,
  REMOTE_CONNECTIONS_PATH,
  REMOTE_HOST_KEY_PATH,
} from "../../shared/workspace-tools/remote.js";
import { reportDiagnostic } from "../../shared/diagnostics.js";
import { sharedWorkspaceAllowed } from "../auth/users/access.js";
import { matchesCookieMutationOrigin } from "../auth/origin.js";
import { readJsonBody } from "../http/body.js";
import {
  localizedRouteError,
  requireRouteIdentity,
  RouteIdentityError,
  withRouteOwner,
  type OwnedRoute,
} from "../http/route-policy.js";
import { respondJson } from "../http/respond.js";
import type { Route, RouteContext } from "../http/router.js";
import { type RemoteRegistry, remoteId } from "./registry.js";
import { RemoteError } from "./errors.js";
import type { RemoteHostKeyProbe } from "./host-key.js";
import type { RemoteTerminalSessions } from "./sessions.js";

const errorStatus: Partial<Record<RemoteError["code"], number>> = {
  conflict: 409,
  notFound: 404,
  limit: 429,
  unavailable: 503,
  hostKeyUnavailable: 503,
};

const remoteConnectionError = localizedRouteError({
  classify(error) {
    if (error instanceof RouteIdentityError) return { status: 403, messageId: "remoteTools.denied" };
    if (error instanceof RemoteError) {
      return { status: errorStatus[error.code] ?? 400, messageId: `remoteTools.${error.code}` };
    }
  },
  invalidBody: { messageId: "remoteTools.invalidInput" },
  fallback: { status: 503, messageId: "remoteTools.unavailable" },
  report: (error) => reportDiagnostic("remote-connections", error),
});

export function remoteConnectionRoutes(
  registry: RemoteRegistry,
  sessions: RemoteTerminalSessions,
  probe: RemoteHostKeyProbe,
  owner: (context: RouteContext) => string,
  projectAccess?: (owner: string, project: string) => Promise<string>,
): Route[] {
  const actor = requireRouteIdentity((context) => {
    if (!sharedWorkspaceAllowed(context.req) || !matchesCookieMutationOrigin(context.req))
      throw new RemoteError("denied");
    return owner(context);
  });
  const routes: OwnedRoute[] = [
    {
      path: REMOTE_PROJECT_PATH,
      method: "POST",
      async handler({ req, res, url }, actor) {
        if (
          !projectAccess ||
          url.search ||
          !req.headers.origin ||
          !req.headers["content-type"]?.startsWith("application/json")
        )
          throw new RouteIdentityError();
        const input = await readJsonBody(req, 16000);
        const project = input.project;
        if (typeof project !== "string" || !project || project.length > 128 || project === "personal")
          throw new RemoteError("invalidInput");
        const name = await projectAccess(actor, project).catch(() => {
          throw new RouteIdentityError();
        });
        const controller = new AbortController();
        res.on("close", () => controller.abort());
        if (res.destroyed) return;
        res.setHeader("Cache-Control", "no-store");
        const result = await registry.projects.handle(actor, project, name, input, controller.signal);
        if (!res.destroyed) respondJson(res, 200, result);
      },
    },
    {
      path: REMOTE_HOST_KEY_PATH,
      method: "POST",
      async handler({ req, res, url }, actor) {
        if (url.search) throw new RemoteError("invalidInput");
        const fingerprint = await probe.read(actor, await readJsonBody(req, 2048));
        respondJson(res, 200, fingerprint);
      },
    },
    {
      path: REMOTE_CONNECTIONS_PATH,
      method: ["GET", "POST", "DELETE"],
      async handler({ req, res, url }, actor) {
        if (req.method === "GET") {
          if (!url.search) return respondJson(res, 200, { items: registry.list(actor) });
          if (url.searchParams.getAll("id").length !== 1 || [...url.searchParams.keys()].some((key) => key !== "id"))
            throw new RemoteError("invalidInput");
          return respondJson(res, 200, { connection: registry.detail(actor, remoteId(url.searchParams.get("id"))) });
        }
        if (url.search) throw new RemoteError("invalidInput");
        const body = await readJsonBody(req, 48 * 1024);
        if (req.method === "DELETE") {
          if (Object.keys(body).some((key) => !["id", "version"].includes(key))) throw new RemoteError("invalidInput");
          const id = remoteId(body.id);
          registry.remove(actor, id, body.version);
          sessions.revoke(actor, id);
          return respondJson(res, 200, { removed: true });
        }
        const { connection, replayed } = await registry.save(actor, body);
        if (!replayed && connection.version > 1) sessions.revoke(actor, connection.id);
        respondJson(res, 200, { connection });
      },
    },
  ];
  return withRouteOwner(routes, actor, { guards: [], onError: remoteConnectionError });
}
