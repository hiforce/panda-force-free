import { directoryKey, sessionMatches, type SessionDiscovery } from "../../shared/engine/session-discovery.js";
import { harnessId, validSessionReference } from "../../shared/engine/session-reference.js";
import type { ProjectSnapshot, SessionSummary } from "../../shared/engine/types.js";
import { errorStatus } from "../../shared/errors.js";
import type { ProjectSessionBinding } from "../conversation-history/session-membership.js";
import type { ProjectRepository } from "../projects/catalog-port.js";
import { ProjectError } from "../projects/catalog-values.js";
import type { ProjectDirectoryPolicy } from "../projects/directory-policy.js";
import type { ManagedProjectSessions, ProjectSessionAccess } from "../projects/session-access.js";
import { parseJson, type Route, type RouteContext } from "../http/router.js";
import { respondJson } from "../http/respond.js";

function queryCursor(url: URL) {
  const cursor = url.searchParams.get("cursor") || null;
  if (cursor && cursor.length > 4096) throw new ProjectError(400, "projects.errorInvalidSessionCursor");
  return cursor;
}

function assignmentBinding(session: SessionSummary): ProjectSessionBinding {
  const { updatedAt } = session;
  return { ...session, updatedAt: typeof updatedAt === "number" ? updatedAt : undefined };
}

export function projectSessionRoutes({
  catalog,
  directoryPolicy,
  access,
  discovery,
  getSession,
  projectSessions,
  authorize,
  authorizeProjectBinding,
  visible,
  changed,
}: {
  catalog: Pick<ProjectRepository, "snapshot" | "project" | "assign">;
  directoryPolicy: ProjectDirectoryPolicy;
  access: Pick<ProjectSessionAccess<RouteContext>, "get" | "managed">;
  discovery: SessionDiscovery;
  getSession(id: string): Promise<SessionSummary>;
  projectSessions?: ManagedProjectSessions<RouteContext>;
  authorize(context: RouteContext, id: string): Promise<void>;
  authorizeProjectBinding(context: RouteContext, id: string): Promise<void>;
  visible?: (context: RouteContext, snapshot: ProjectSnapshot) => ProjectSnapshot | Promise<ProjectSnapshot>;
  changed(context: RouteContext, snapshot: ProjectSnapshot): Promise<void>;
}): Route[] {
  const candidates = new Map<string, SessionSummary>();
  return [
    {
      path: "/api/projects/directories",
      method: "GET",
      handler: async (context) => {
        const cursor = queryCursor(context.url),
          assigned = new Set((await catalog.snapshot()).assignments.map((entry) => entry.id));
        const result = await discovery.directories(cursor, assigned);
        if (!cursor) {
          const directories = new Map(result.directories.map((entry) => [entry.path, { ...entry }]));
          for (const session of await access.managed(context)) {
            const path = directoryKey(session.cwd || ""),
              entry = directories.get(path) || { path, count: 0, unassignedCount: 0 };
            entry.unassignedCount ??= entry.count;
            entry.count++;
            if (!assigned.has(session.id)) entry.unassignedCount++;
            directories.set(path, entry);
          }
          result.directories = [...directories.values()];
        }
        respondJson(context.res, 200, result);
      },
    },
    {
      path: "/api/projects/assign",
      method: "POST",
      guards: [parseJson()],
      handler: async (context) => {
        const { projectId, sessionIds, revision } = context.json ?? {};
        if (projectId !== null && typeof projectId !== "string")
          throw new ProjectError(400, "projects.errorProjectNotFound");
        if (projectId !== null) {
          await catalog.project(projectId);
          await authorize(context, projectId);
        }
        if (
          !Array.isArray(sessionIds) ||
          !sessionIds.length ||
          sessionIds.length > 100 ||
          !sessionIds.every(validSessionReference)
        )
          throw new ProjectError(400, "projects.errorSelectBetween1And100Sessions");
        const sessions: ProjectSessionBinding[] = [];
        for (const id of sessionIds) {
          try {
            const session = harnessId(id)
              ? await access.get(context, id)
              : projectId === null && directoryPolicy.allowExternal
                ? { id }
                : candidates.get(id) || (await getSession(id));
            if (!harnessId(id) && !directoryPolicy.allowExternal && !directoryPolicy.remember(session))
              throw new Error("Session outside project root");
            sessions.push(assignmentBinding(session));
          } catch {
            throw new ProjectError(404, "projects.errorSessionNotFoundRefreshTheSessionListAndTryAgain");
          }
        }
        const ids = sessionIds.map(harnessId).filter((id) => id !== null);
        let snapshot;
        try {
          snapshot =
            projectId !== null && ids.length && projectSessions?.withAssignmentCheckpoints
              ? await projectSessions.withAssignmentCheckpoints(context, ids, async (managed) => {
                  await authorizeProjectBinding(context, projectId);
                  const bindings = new Map(managed.map((session) => [session.id, session]));
                  return catalog.assign(
                    projectId,
                    sessions.map((session) => bindings.get(session.id) ?? session),
                    revision,
                  );
                })
              : await catalog.assign(projectId, sessions, revision);
        } catch (error) {
          if (errorStatus(error) === 404 && !(error instanceof ProjectError))
            throw new ProjectError(404, "projects.errorSessionNotFoundRefreshTheSessionListAndTryAgain");
          throw error;
        }
        await changed(context, snapshot);
      },
    },
    {
      path: "/api/projects/history",
      method: "GET",
      handler: async (context) => {
        const { res, url } = context;
        const cursor = queryCursor(url);
        const search = (url.searchParams.get("search") || "").slice(0, 200);
        const directory = url.searchParams.get("directory");
        const result = await discovery.history({
          cursor,
          search,
          ...(directory === null ? {} : { directory: directory.slice(0, 4096) }),
        });
        if (!cursor) {
          const managed = (await access.managed(context)).filter((session) =>
            sessionMatches(session, {
              search: search.trim().toLocaleLowerCase(),
              ...(directory === null ? {} : { directory: directoryKey(directory) }),
            }),
          );
          result.sessions = [...managed, ...result.sessions];
        }
        if (visible) {
          const snapshot = await catalog.snapshot();
          const permitted = new Set((await visible(context, snapshot)).projects.map(({ id }) => id));
          const hidden = new Set(
            snapshot.assignments.filter(({ projectId }) => !permitted.has(projectId)).map(({ id }) => id),
          );
          result.sessions = result.sessions.filter(({ id }) => !hidden.has(id));
        }
        for (const session of result.sessions) {
          candidates.delete(session.id);
          candidates.set(session.id, session);
          while (candidates.size > 10000) {
            const oldest = candidates.keys().next();
            if (oldest.done) break;
            candidates.delete(oldest.value);
          }
        }
        respondJson(res, 200, result);
      },
    },
  ];
}
