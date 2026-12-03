import { expect, test } from "bun:test";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { ContentAccessError } from "../../src/server/content-access/contracts.js";
import { projectRoutes } from "../../src/server/application/project-http-routes.js";
import { createRouter } from "../../src/server/http/router.js";
import { ProjectError } from "../../src/server/projects/catalog.js";
import { ProjectDirectoryPolicy } from "../../src/server/projects/directory-policy.js";
import type { ProjectSnapshot } from "../../src/shared/engine/types.js";

test("project HTTP guards preserve mutation order, limits and authorization at the binding checkpoint", async () => {
  const calls: string[] = [];
  const projectId = "test-project";
  const managedId = "00abcdef-aaaa-bbbb-cccc-ddeeff001122";
  const sessionId = "harness:" + managedId;
  const checkpoint = { throughBytes: 12, throughSeq: 3 };
  let revision = 1;
  let committedMembers = false;
  let lostOptions = true;
  let checkpointActive = false;
  let revoked = false;
  const snapshot = (): ProjectSnapshot => ({ revision, projects: [], assignments: [] });
  const dispatch = createRouter(
    projectRoutes({
      catalog: {
        snapshot,
        project(id) {
          calls.push("project");
          if (id !== projectId) throw new ProjectError(404, "projects.errorProjectNotFound");
        },
        save: snapshot,
        assign(id, sessions) {
          calls.push("assign");
          expect(id).toBe(projectId);
          expect(sessions).toEqual([{ id: sessionId, checkpoint }]);
          expect(checkpointActive).toBe(true);
          revision++;
          return snapshot();
        },
      },
      workspaces: {
        create: async () => snapshot(),
        ensure: async () => ({ path: "/fixture/workspace", state: "ready" }),
      },
      projectOwner: () => "owner",
      authorizeProjectBinding: async () => {
        calls.push(checkpointActive ? "recheck" : "authorize");
        if (checkpointActive && revoked) throw Object.assign(new Error("Revoked during binding"), { status: 404 });
      },
      projectMembers: {
        isCreator: async () => true,
        snapshot: async (_context, value) => value,
        select: async () => [],
        options: async () => {
          calls.push("options");
          if (lostOptions) throw new Error("Unpublished local details");
          return { editable: true, revision, members: [] };
        },
        update: async () => {
          if (committedMembers) throw new ContentAccessError("conflict");
          calls.push("update");
          committedMembers = true;
          revision++;
        },
      },
      projectSessions: {
        get: async (_context, id) => ({ id: "harness:" + id }),
        list: async () => [],
        withAssignmentCheckpoints: async (_context, ids, commit) => {
          expect(ids).toEqual([managedId]);
          checkpointActive = true;
          try {
            return await commit([{ id: sessionId, checkpoint }]);
          } finally {
            checkpointActive = false;
          }
        },
      },
      directoryPolicy: new ProjectDirectoryPolicy("/fixture", true),
      request: async () => ({ data: [], nextCursor: null }),
      getSession: async (id) => ({ id }),
      observeNativeThreadState: () => ({ isCurrent: () => true, recordPaths: () => {}, recordReview: () => {} }),
      broadcast(event) {
        expect(event.revision).toBe(revision);
        calls.push("broadcast");
      },
    }),
  );
  const server = createServer((req, res) => void dispatch({ req, res, url: new URL(req.url ?? "/", "http://local") }));
  try {
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const base = "http://127.0.0.1:" + (server.address() as AddressInfo).port;
    const project = base + "/api/projects";
    const members = project + "/members?project=" + projectId;
    const send = (url: string, method: string, body: string, headers: HeadersInit = {}) =>
      fetch(url, { method, body, headers });
    const forbiddenOrigin = { origin: "https://other.invalid" };
    const method = await send(project, "PUT", "[", forbiddenOrigin);
    expect(method.status).toBe(405);
    expect(method.headers.get("allow")).toBe("GET, POST, PATCH");

    const blocked = await send(project + "/assign", "POST", "[", forbiddenOrigin);
    expect(blocked.status).toBe(403);
    expect((await blocked.json()).messageId).toBe("projects.errorCrossOriginRequestRejected");
    const malformedOrigin = await send(project + "/assign", "POST", "[", { origin: "invalid" });
    expect(malformedOrigin.status).toBe(503);
    expect((await malformedOrigin.json()).messageId).toBe(
      "common.projectInformationIsTemporarilyUnavailablePleaseRetry",
    );
    expect((await send(project + "/workspace", "POST", "{}", { origin: base + "/legacy" })).status).toBe(400);
    expect((await send(project + "/assign", "POST", " ".repeat(256000) + "{}")).status).toBe(413);
    expect(calls).toEqual([]);

    const unknown = await send(project + "/members?project=unknown", "PUT", "[");
    expect(unknown.status).toBe(404);
    expect((await unknown.json()).messageId).toBe("projects.errorProjectNotFound");
    expect((await send(members, "PUT", "[")).status).toBe(400);
    expect((await send(members, "PUT", " ".repeat(16384) + "{}")).status).toBe(413);
    expect(calls.splice(0)).toEqual(["project", "project", "project"]);

    const updated = await send(members, "PUT", "{}");
    expect(updated.status).toBe(503);
    expect(await updated.json()).toMatchObject({
      error: "Project information is temporarily unavailable. Please retry.",
      messageId: "common.projectInformationIsTemporarilyUnavailablePleaseRetry",
    });
    expect(calls.splice(0)).toEqual(["project", "update", "broadcast", "options"]);
    lostOptions = false;
    const recovered = await fetch(members);
    expect((await recovered.json()).revision).toBe(2);
    const stale = await send(members, "PUT", "{}");
    expect(stale.status).toBe(409);
    expect((await stale.json()).messageId).toBe(
      "projects.errorProjectsChangedInAnotherWindowReviewTheLatestInformationAndTryAgain",
    );
    expect(calls.splice(0)).toEqual(["project", "options", "project"]);

    const body = JSON.stringify({ projectId, sessionIds: [sessionId], revision });
    revoked = true;
    const denied = await send(project + "/assign", "POST", body);
    expect(denied.status).toBe(404);
    expect((await denied.json()).messageId).toBe("projects.errorSessionNotFoundRefreshTheSessionListAndTryAgain");
    expect(revision).toBe(2);
    expect(calls.splice(0)).toEqual(["project", "authorize", "recheck"]);
    revoked = false;
    const assigned = await send(project + "/assign", "POST", body);
    expect(assigned.status).toBe(200);
    expect((await assigned.json()).revision).toBe(3);
    expect(calls).toEqual(["project", "authorize", "recheck", "assign", "broadcast"]);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
