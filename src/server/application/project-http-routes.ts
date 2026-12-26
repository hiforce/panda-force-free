import { sharedWorkspaceAllowed } from "../auth/users/access.js";
import { ContentAccessError } from "../content-access/contracts.js";
import { ProjectError } from "../projects/catalog-values.js";
import { ProjectSessionAccess, type ManagedProjectSessions } from "../projects/session-access.js";
import type { ProjectMembers } from "../projects/project-members.js";
import { projectSessionRequest, type ProjectDirectoryPolicy } from "../projects/directory-policy.js";
import type { SessionHistory } from "../conversation-history/ports.js";
import type { ProjectWorkspaceService } from "../projects/workspaces/service.js";
import { createSessionDiscovery } from "../conversation/discovery.js";
import type { ProjectRepository } from "../projects/catalog-port.js";
import type { ProjectSnapshot, SessionSummary } from "../../shared/engine/types.js";
import { errorCode, errorStatus } from "../../shared/errors.js";
import type { RpcRequest } from "../../shared/rpc-types.js";
import { errorPayload } from "../i18n/error-payload.js";
import { readJsonBody, RequestBodyError } from "../http/body.js";
import { projectSessionRoutes } from "./project-session-http-routes.js";
import { parseJson, type Route, type RouteContext } from "../http/router.js";
import { respondJson } from "../http/respond.js";

function projectOrigin({ req }: RouteContext) {
  if (
    req.method !== "GET" &&
    (req.headers["sec-fetch-site"] === "cross-site" ||
      (req.headers.origin && new URL(req.headers.origin).host !== req.headers.host))
  )
    throw new ProjectError(403, "projects.errorCrossOriginRequestRejected");
}

function projectError({ res }: RouteContext, failure: unknown) {
  let error = failure;
  if (failure instanceof ContentAccessError) {
    switch (failure.code) {
      case "conflict":
        error = new ProjectError(
          409,
          "projects.errorProjectsChangedInAnotherWindowReviewTheLatestInformationAndTryAgain",
        );
        break;
      case "invalidInput":
        error = new ProjectError(400, "projects.errorProjectMembers");
        break;
      case "forbidden":
      case "notFound":
        error = new ProjectError(404, "projects.errorProjectNotFound");
        break;
    }
  }
  if (error instanceof ProjectError)
    return respondJson(res, error.status, { ...errorPayload(error.messageId), error: error.message });
  if (error instanceof RequestBodyError) return respondJson(res, error.status, { error: error.message });

  // Record operational failures without logging submitted project data.
  console.warn(
    "[panda-force] project API failed:",
    errorCode(error) || (error instanceof Error ? error.name : "unknown"),
  );
  respondJson(res, 503, errorPayload("common.projectInformationIsTemporarilyUnavailablePleaseRetry"));
}

type ProjectRouteOptions = {
  catalog: Pick<ProjectRepository, "snapshot" | "project" | "save" | "assign">;
  workspaces: Pick<ProjectWorkspaceService, "create" | "ensure">;
  projectOwner(context: RouteContext): string | undefined;
  authorizeProjectBinding?(context: RouteContext, projectId: string): Promise<void>;
  projectSessions?: ManagedProjectSessions<RouteContext>;
  projectMembers?: ProjectMembers;
  directoryPolicy: ProjectDirectoryPolicy;
  request: RpcRequest;
  getSession(id: string): Promise<SessionSummary>;
  observeNativeThreadState: SessionHistory["observeNativeThreadState"];
  broadcast(message: { type: "project-catalog/changed"; revision: number }): void;
};

export function projectRoutes({
  catalog,
  workspaces,
  projectOwner,
  authorizeProjectBinding = async () => {},
  projectSessions,
  projectMembers,
  directoryPolicy,
  request: nativeRequest,
  getSession: nativeGetSession,
  observeNativeThreadState,
  broadcast,
}: ProjectRouteOptions): Route[] {
  const getSession = async (id: string) => {
    const session = await nativeGetSession(id);
    if (!(await directoryPolicy.admit(session)))
      throw new ProjectError(404, "projects.errorSessionNotFoundRefreshTheSessionListAndTryAgain");
    return session;
  };
  const request = projectSessionRequest(nativeRequest, directoryPolicy, nativeGetSession, observeNativeThreadState);
  const access = new ProjectSessionAccess({ policy: directoryPolicy, native: getSession, managed: projectSessions });
  const discovery = createSessionDiscovery({
    request,
    observeCatalog: () => {
      const observation = observeNativeThreadState();
      return (result) => observation.recordPaths(result, "thread/list");
    },
  });
  const visible = (context: RouteContext, snapshot: ProjectSnapshot) =>
    projectMembers?.snapshot(context, snapshot) ?? snapshot;
  const filtered = async (context: RouteContext, snapshot: ProjectSnapshot) =>
    access.snapshot(context, await visible(context, snapshot));

  async function authorize(context: RouteContext, id: string) {
    try {
      await authorizeProjectBinding(context, id);
    } catch (error) {
      if (errorStatus(error) === 404) throw new ProjectError(404, "projects.errorProjectNotFound");
      throw error;
    }
  }

  const changed = async (context: RouteContext, snapshot: ProjectSnapshot, status = 200) => {
    broadcast({ type: "project-catalog/changed", ...directoryPolicy.snapshot(snapshot) });
    respondJson(context.res, status, await filtered(context, snapshot));
  };

  const routes: Route[] = [
    {
      path: "/api/projects/workspace",
      method: "POST",
      guards: [parseJson()],
      handler: async (context) => {
        const { res, json: body = {} } = context;
        if (typeof body.projectId !== "string") throw new ProjectError(400, "projects.errorInvalidProjectDetails");
        if (projectMembers) await authorize(context, body.projectId);
        const workspace = await workspaces.ensure(body.projectId);
        const snapshot = await catalog.snapshot();
        broadcast({ type: "project-catalog/changed", ...directoryPolicy.snapshot(snapshot) });
        respondJson(res, 200, { ...(await filtered(context, snapshot)), workspace });
      },
    },
    {
      path: "/api/projects",
      method: ["GET", "POST", "PATCH"],
      handler: async (context) => {
        const { req, res } = context;
        res.setHeader("cache-control", "private, no-store");
        if (req.method === "GET") return respondJson(res, 200, await filtered(context, await catalog.snapshot()));
        const body = await readJsonBody(req);
        if (req.method === "POST") {
          if (body.id !== undefined) throw new ProjectError(400, "projects.errorInvalidProjectDetails");
          const members = await projectMembers?.select(body.members);
          const snapshot = await workspaces.create(
            body,
            body.revision,
            body.operationId,
            projectOwner(context),
            members,
          );
          await changed(context, snapshot, 201);
          return;
        }
        if (typeof body.id !== "string") throw new ProjectError(400, "projects.errorProjectNotFound");
        if (projectMembers) {
          if (!sharedWorkspaceAllowed(req) && !(await projectMembers.isCreator(context, body.id)))
            throw new ProjectError(404, "projects.errorProjectNotFound");
          await authorize(context, body.id);
        }
        await changed(context, await catalog.save(body, body.revision));
      },
    },
    {
      path: "/api/projects/members",
      method: ["GET", "PUT"],
      handler: async (context) => {
        context.res.setHeader("cache-control", "private, no-store");
        const id = context.url.searchParams.get("project") ?? undefined;
        if (!projectMembers) {
          if (context.req.method === "GET")
            return respondJson(context.res, 200, { editable: !id, revision: null, members: [] });
          throw new ProjectError(404, "projects.errorProjectNotFound");
        }
        if (id !== undefined && !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/.test(id))
          throw new ProjectError(400, "projects.errorInvalidProjectDetails");
        if (id) await catalog.project(id);
        if (context.req.method === "PUT") {
          if (!id) throw new ProjectError(400, "projects.errorInvalidProjectDetails");
          const input = await readJsonBody(context.req, 16 * 1024);
          await projectMembers.update(context, id, input.members, input.revision, input.ownerId);
          broadcast({ type: "project-catalog/changed", revision: (await catalog.snapshot()).revision });
        }
        respondJson(context.res, 200, await projectMembers.options(context, id));
      },
    },
    ...projectSessionRoutes({
      catalog,
      directoryPolicy,
      access,
      discovery,
      getSession,
      projectSessions,
      authorize,
      authorizeProjectBinding,
      visible: projectMembers ? visible : undefined,
      changed,
    }),
  ];
  return routes.map((route) => ({
    ...route,
    guards: [projectOrigin, ...(route.guards ?? [])],
    onError: projectError,
  }));
}
