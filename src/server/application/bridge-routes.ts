import { errorStatus } from "../../shared/errors.js";
import { config } from "../config.js";
import type { RuntimeServices } from "./runtime-services.js";
import { projectRoutes } from "./project-http-routes.js";
import { respondError, respondJson } from "../http/respond.js";
import { parseJson, type Route } from "../http/router.js";
import { engineRpcRoute } from "./engine-rpc-route.js";
import { sharedWorkspaceAllowed } from "../auth/users/access.js";

function eventStreamRoute({
  browserWire,
  cluster,
  watchPasswordSession,
  idaasAuth,
  projectVisibility,
  directoryPolicy,
  sseClients,
  engineDriver,
  pendingEngineRequests,
}: Pick<
  RuntimeServices,
  | "browserWire"
  | "cluster"
  | "watchPasswordSession"
  | "idaasAuth"
  | "projectVisibility"
  | "directoryPolicy"
  | "sseClients"
  | "engineDriver"
  | "pendingEngineRequests"
>): Route {
  return {
    path: "/api/events",
    method: "GET",
    handler: async ({ req, res, idaasSession, url }) => {
      browserWire.register(res, url.searchParams.get("protocol") === "engine-v1");
      res.writeHead(200, {
        "content-type": "text/event-stream; charset=utf-8",
        "cache-control": "no-cache, no-transform",
        connection: "keep-alive",
        "x-accel-buffering": "no",
        "x-content-type-options": "nosniff",
      });
      res.flushHeaders?.();
      if (idaasAuth && idaasSession) {
        const unwatch = idaasAuth.watch(idaasSession.id, () => {
          if (!res.writableEnded) res.end(`data: ${JSON.stringify({ type: "auth/required" })}\n\n`);
        });
        res.once("close", unwatch);
      }
      if (!idaasAuth && watchPasswordSession) {
        const unwatch = await watchPasswordSession(req, () =>
          res.end(`data: ${JSON.stringify({ type: "auth/required" })}\n\n`),
        );
        res.once("close", unwatch);
        if (res.destroyed || res.writableEnded) {
          unwatch();
          return;
        }
      }
      res.write("retry: 1000\n\n");
      if (cluster)
        await cluster.connectEvents(
          typeof req.headers["last-event-id"] === "string" ? req.headers["last-event-id"] : "",
          (events, resync) => {
            if (res.destroyed) return;
            for (const event of events)
              res.write(`id: ${event.fence}:${event.sequence}\ndata: ${browserWire.stringify(res, event.data)}\n\n`);
            if (resync) res.write(`data: ${JSON.stringify({ type: "bridge/resync" })}\n\n`);
            sseClients.add(res);
          },
        );
      else sseClients.add(res);
      if (res.destroyed) return;
      res.write(
        `data: ${JSON.stringify({ type: "projects/visibility", ...directoryPolicy.visibility(await projectVisibility.snapshot()) })}\n\n`,
      );
      res.write(
        `data: ${JSON.stringify({ type: "bridge/status", status: engineDriver.connected ? "connected" : "connecting" })}\n\n`,
      );
      for (const payload of pendingEngineRequests.values())
        res.write(`data: ${browserWire.stringify(res, { type: "engine/request", payload })}\n\n`);
      req.on("close", () => sseClients.delete(res));
    },
  };
}

function projectVisibilityRoute({
  directoryPolicy,
  projectVisibility,
  broadcast,
}: Pick<RuntimeServices, "directoryPolicy" | "projectVisibility" | "broadcast">): Route {
  return {
    path: "/api/projects/visibility",
    method: ["GET", "POST"],
    guards: [parseJson(undefined, "POST")],
    onError: ({ res }, error) => respondError(res, errorStatus(error, 400), error),
    handler: async ({ req, res, json }) => {
      if (req.method === "POST") {
        if (!json || typeof json.hidden !== "boolean") throw new Error("Invalid project visibility");
        const { project, hidden, expectedHiddenAt } = json;
        if (!directoryPolicy.allowsPath(project)) throw new Error("Directory is outside the project root");
        if (await projectVisibility.setHidden(project, hidden, expectedHiddenAt))
          broadcast({ type: "projects/visibility", ...(await projectVisibility.snapshot()) });
      }
      respondJson(res, 200, directoryPolicy.visibility(await projectVisibility.snapshot()));
    },
  };
}

function environmentRoutes({
  initialChoice,
  appServerConnection,
  attachmentStorage,
  browseRoots,
  defaultCwd,
  engineDriver,
  homeDir,
  projectless,
  reviewRoots,
}: Pick<
  RuntimeServices,
  | "appServerConnection"
  | "attachmentStorage"
  | "browseRoots"
  | "defaultCwd"
  | "engineDriver"
  | "homeDir"
  | "projectless"
  | "reviewRoots"
> & { initialChoice?: () => Promise<boolean> }): Route[] {
  return [
    {
      path: "/api/health",
      handler: ({ res }) =>
        respondJson(res, 200, {
          ok: true,
          codex: engineDriver.connected,
          engine: { id: engineDriver.descriptor.id, connected: engineDriver.connected },
          version: config.version,
          appServerMode: appServerConnection.mode,
        }),
    },
    {
      path: "/api/config",
      handler: async ({ req, res }) =>
        respondJson(res, 200, {
          engine: engineDriver.descriptor,
          initialChoiceRequired: await initialChoice?.().catch(() => true),
          sharedWorkspace: sharedWorkspaceAllowed(req),
          ...(sharedWorkspaceAllowed(req)
            ? {
                home: homeDir,
                defaultCwd,
                sessionDirectoryRoots: config.sessionDirectoryRoots,
                reviewRoot: reviewRoots[0],
                browseRoots,
                allowExternalDirectories: config.allowExternalDirectories,
                projectWorkspaceRoot: config.projectWorkspaceRoot,
                projectless,
              }
            : { projectless: true }),
          attachmentStorage: attachmentStorage ? "oss" : "local",
          attachmentUrlPrefix: attachmentStorage?.urlPrefix || null,
        }),
    },
  ];
}

interface BridgeRouteOptions {
  projects: Parameters<typeof projectRoutes>[0];
  events: Parameters<typeof eventStreamRoute>[0];
  visibility: Parameters<typeof projectVisibilityRoute>[0];
  environment: Parameters<typeof environmentRoutes>[0];
  dispatchBrowserMessage: Parameters<typeof engineRpcRoute>[0];
}

/** Preserve route precedence while passing each endpoint only the capabilities it uses. */
export function bridgeRoutes({
  projects,
  events,
  visibility,
  environment,
  dispatchBrowserMessage,
}: BridgeRouteOptions): Route[] {
  return [
    {
      path: "/api/engine",
      method: "GET",
      handler: ({ res }) => respondJson(res, 200, { engine: environment.engineDriver.descriptor }),
    },
    {
      path: "/api/approvals",
      method: "GET",
      handler: ({ res }) => respondJson(res, 200, { requests: [...events.pendingEngineRequests.values()] }),
    },
    ...projectRoutes(projects),
    eventStreamRoute(events),
    engineRpcRoute(dispatchBrowserMessage),
    projectVisibilityRoute(visibility),
    ...environmentRoutes(environment),
  ];
}
