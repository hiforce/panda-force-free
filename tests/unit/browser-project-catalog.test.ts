import { afterEach, expect, spyOn, test } from "bun:test";
import { assembleInputSessions } from "../../src/client/application/input-sessions.js";
import { createProjectCatalog } from "../../src/client/projects/catalog.js";
import type { ProjectSnapshot } from "../../src/shared/engine/types.js";

const fetchImpl = globalThis.fetch;
const project = { id: "project-one", name: "One", code: "one" };
const snapshot: ProjectSnapshot = { revision: 7, projects: [project], assignments: [] };
const hidden: ProjectSnapshot = { ...snapshot, projects: [] };
const conflictId = "projects.errorProjectsChangedInAnotherWindowReviewTheLatestInformationAndTryAgain";
const conflict = () => Response.json({ messageId: conflictId, error: "Stale revision" }, { status: 409 });

function projectFetch(handler: (path: string, options?: RequestInit) => Response | Promise<Response>) {
  globalThis.fetch = Object.assign(
    async (path: RequestInfo | URL, options?: RequestInit) => handler(String(path), options),
    {
      preconnect: fetchImpl.preconnect,
    },
  );
}

afterEach(() => {
  globalThis.fetch = fetchImpl;
});

test("a failed catalog GET never waits for its own conflict refresh", async () => {
  let reads = 0;
  projectFetch((path) => {
    expect(path).toBe("/api/projects");
    return ++reads === 1 ? conflict() : Response.json(snapshot);
  });
  const catalog = createProjectCatalog({ state: { threads: [] } });
  await expect(catalog.load()).rejects.toMatchObject({ status: 409, messageId: conflictId });
  expect(reads).toBe(1);
  expect(catalog.ready).toBe(false);
  await catalog.load();
  expect(catalog.get(project.id)).toEqual(project);
  expect(reads).toBe(2);
});

test("same-revision membership invalidation fences a delayed catalog read", async () => {
  const prior = Promise.withResolvers<Response>();
  const fresh = Promise.withResolvers<Response>();
  const requestedFresh = Promise.withResolvers<void>();
  let reads = 0;
  projectFetch(() => {
    if (++reads === 1) return prior.promise;
    requestedFresh.resolve();
    return fresh.promise;
  });
  const views: string[][] = [];
  const catalog = createProjectCatalog({
    state: { threads: [] },
    onChange: () => views.push(catalog.projects().map(({ id }) => id)),
  });
  catalog.apply(snapshot);
  const started = catalog.load();
  expect(catalog.load()).toBe(started);
  let finished = false;
  void started.then(() => {
    finished = true;
  });
  catalog.apply({ revision: snapshot.revision, reloadRequired: true });
  prior.resolve(Response.json({ ...snapshot, projects: [{ ...project, name: "Late result" }] }));
  await requestedFresh.promise;
  expect(catalog.get(project.id)).toBe(project);
  expect(views).toEqual([[project.id]]);
  expect(finished).toBe(false);
  fresh.resolve(Response.json(hidden));
  await started;
  expect(catalog.revision).toBe(snapshot.revision);
  expect(catalog.get(project.id)).toBeUndefined();
  expect(views).toEqual([[project.id], []]);
  expect(reads).toBe(2);
});

test("catalog invalidation bursts stop after three coalesced reads and allow a fresh load", async () => {
  const views: string[][] = [];
  const catalog = createProjectCatalog({
    state: { threads: [] },
    onChange: () => views.push(catalog.projects().map(({ id }) => id)),
  });
  let reads = 0;
  let storm = true;
  const signals: (AbortSignal | null | undefined)[] = [];
  projectFetch((path, options) => {
    expect(path).toBe("/api/projects");
    signals.push(options?.signal);
    // Keep the fixture finite even against an implementation with no retry cap.
    if (++reads <= 5 && storm) {
      queueMicrotask(() => catalog.apply({ revision: snapshot.revision, reloadRequired: true }));
      return Response.json(snapshot);
    }
    return Response.json(hidden);
  });
  const started = catalog.load();
  expect(catalog.load()).toBe(started);
  await expect(started).rejects.toMatchObject({ messageId: "errors.couldNotLoadProjects" });
  expect(reads).toBe(3);
  expect(signals[0]).toBeInstanceOf(AbortSignal);
  expect(new Set(signals).size).toBe(1);
  expect(catalog.ready).toBe(false);
  expect(views).toEqual([]);
  storm = false;
  await catalog.load();
  expect(catalog.ready).toBe(true);
  expect(catalog.projects()).toEqual([]);
  expect(views).toEqual([[]]);
  expect(reads).toBe(4);
  expect(signals[3]).not.toBe(signals[0]);
});

test("catalog deadline aborts a pending read and releases its shared load", async () => {
  const catalog = createProjectCatalog({ state: { threads: [] } });
  const deadline = new AbortController();
  const timeout = spyOn(AbortSignal, "timeout").mockReturnValueOnce(deadline.signal);
  try {
    projectFetch((_path, options) => {
      expect(options?.signal).toBe(deadline.signal);
      return new Promise((_, reject) => {
        deadline.signal.addEventListener("abort", () => reject(deadline.signal.reason), { once: true });
      });
    });
    const loading = catalog.load();
    catalog.apply({ revision: snapshot.revision, reloadRequired: true });
    deadline.abort(new DOMException("Fixture deadline", "TimeoutError"));
    await expect(loading).rejects.toMatchObject({ messageId: "errors.couldNotLoadProjects" });
    expect(catalog.ready).toBe(false);
    projectFetch(() => Response.json(snapshot));
    await catalog.load();
    expect(catalog.get(project.id)).toEqual(project);
  } finally {
    timeout.mockRestore();
  }
});

test("a directory conflict refreshes the catalog once and preserves the original error", async () => {
  const catalog = createProjectCatalog({ state: { threads: [] } });
  const requests: string[] = [];
  projectFetch((path) => {
    requests.push(path);
    return path === "/api/projects" ? Response.json(snapshot) : conflict();
  });
  await expect(catalog.directoryIndex.read()).rejects.toMatchObject({ status: 409, messageId: conflictId });
  expect(requests).toEqual(["/api/projects/directories?cursor=", "/api/projects"]);
  expect(catalog.ready).toBe(true);
});

test("a failed refresh preserves the write conflict, while gateway HTML does not trigger a retry", async () => {
  const writes: unknown[] = [];
  let reads = 0;
  projectFetch((path, options) => {
    expect(path).toBe("/api/projects");
    expect(options?.cache).toBe("no-store");
    if (options?.method === "PATCH") {
      expect(new Headers(options.headers).get("content-type")).toBe("application/json");
      writes.push(JSON.parse(String(options.body)));
      return writes.length === 1 ? conflict() : new Response("<html>gateway detail</html>", { status: 409 });
    }
    reads++;
    return new Response("<html>gateway detail</html>", { status: 502 });
  });
  const catalog = createProjectCatalog({ state: { threads: [] } });
  catalog.apply(snapshot);
  const input = { id: project.id, code: project.code, name: "Edited", revision: 3, operationId: "test-operation" };
  await expect(catalog.save(input)).rejects.toMatchObject({ status: 409, messageId: conflictId, reason: "http" });
  expect(writes).toEqual([input]);
  expect(reads).toBe(1);
  try {
    await catalog.save(input);
    throw new Error("Expected an invalid response");
  } catch (error) {
    expect(error).toMatchObject({ status: 409, reason: "invalidResponse", payload: null });
    expect(String(error)).not.toContain("gateway detail");
  }
  expect(writes).toEqual([input, input]);
  expect(reads).toBe(1);
});

test("a late write receipt cannot restore a revoked project to the catalog", async () => {
  const write = Promise.withResolvers<Response>();
  let reads = 0;
  projectFetch((path, options) => {
    if (path === "/api/projects/assign" && options?.method === "POST") return write.promise;
    expect(path).toBe("/api/projects");
    reads++;
    return Response.json(hidden);
  });
  const catalog = createProjectCatalog({ state: { threads: [] } });
  catalog.apply(snapshot);
  const saved = catalog.assign(project.id, ["session"]);
  catalog.apply({ revision: snapshot.revision, reloadRequired: true });
  await catalog.load();
  expect(catalog.get(project.id)).toBeUndefined();
  write.resolve(Response.json(snapshot));
  expect(await saved).toEqual(snapshot);
  await catalog.load();
  expect(catalog.get(project.id)).toBeUndefined();
  expect(reads).toBe(2);
});

test("malformed catalog and workspace results leave the current revision intact", async () => {
  let reads = 0;
  projectFetch((path) =>
    path === "/api/projects/workspace"
      ? Response.json({ ...snapshot, revision: 99 })
      : Response.json(++reads === 1 ? { ...snapshot, revision: 99, projects: [null] } : { ...hidden, revision: 8 }),
  );
  const catalog = createProjectCatalog({ state: { threads: [] } });
  catalog.apply(snapshot);
  await expect(catalog.workspace(project.id)).rejects.toMatchObject({ status: 200, reason: "invalidResponse" });
  await expect(catalog.load()).rejects.toMatchObject({ status: 200, reason: "invalidResponse" });
  expect(catalog.revision).toBe(7);
  expect(catalog.get(project.id)).toBe(project);
  await catalog.load();
  expect(catalog.revision).toBe(8);
  expect(catalog.get(project.id)).toBeUndefined();
});

for (const mode of ["native", "managed"] as const) {
  test(mode + " session creation consumes a confirmed binding without restoring a revoked project", async () => {
    const thread = { id: mode === "native" ? "native-session" : "harness:00abcdef-aaaa-bbbb-cccc-ddeeff001122" };
    const creation = Promise.withResolvers<{
      thread: typeof thread;
      pandaProjectId: string;
      pandaProjectCatalog?: ProjectSnapshot;
      pandaHarness?: boolean;
      pandaProjectBinding?: { threadId: string; projectId: string };
    }>();
    const started = Promise.withResolvers<void>();
    const visibleCatalog = Promise.withResolvers<Response>();
    let catalogReads = 0;
    projectFetch((path, options) => {
      expect(path).toBe("/api/projects");
      expect(options?.method).toBeUndefined();
      catalogReads++;
      return visibleCatalog.promise;
    });
    const catalog = createProjectCatalog({ state: { threads: [] } });
    catalog.apply(hidden);
    const service = assembleInputSessions({
      state: { projectless: false },
      selection: { current: 0 },
      sessions: { addSummary() {}, replaceActive() {} },
      viewUpdates: { request() {} },
      navigationPort: { rememberActiveThread() {} },
      workspacePort: { async prepareBusinessSession() {} },
      projectsPort: { businessProjects: catalog },
      deliveryPort: { lockIfFree() {} },
      transportPort: {
        rpc(method: string) {
          expect(method).toBe("thread/start");
          started.resolve();
          return creation.promise;
        },
      },
    } as unknown as Parameters<typeof assembleInputSessions>[0]);
    const input = service.prepareInputSession({
      thread: null,
      cwd: "/workspace",
      model: "fixture",
      policy: {},
      projectId: project.id,
      generation: 0,
      pending: { owner: "pending" },
      token: {},
    });
    await started.promise;
    creation.resolve(
      mode === "native"
        ? { thread, pandaProjectId: project.id, pandaProjectCatalog: snapshot }
        : {
            thread,
            pandaProjectId: project.id,
            pandaHarness: true,
            pandaProjectBinding: { threadId: thread.id, projectId: project.id },
          },
    );
    expect(await input).toMatchObject(thread);
    expect(catalog.sessionProject(thread.id)).toEqual({ project: null, projectReadMessage: "common.loadingProjects" });
    expect(catalog.projectForSession(thread.id)).toBeUndefined();
    const authorizedUpdate = catalog.load();
    visibleCatalog.resolve(Response.json(hidden));
    await authorizedUpdate;
    expect(catalog.sessionProject(thread.id).projectReadMessage).toBeUndefined();
    expect(catalog.get(project.id)).toBeUndefined();
    expect(catalog.pendingAssignments.has(thread.id)).toBe(false);
    expect(catalogReads).toBe(1);
  });
}

test("failed, older and authoritative catalog reads do not conflate assignment status and access", async () => {
  const threadId = "pending-session";
  const catalog = createProjectCatalog({ state: { threads: [] } });
  catalog.apply(snapshot);
  let reply = Response.json({ error: "Gateway failure" }, { status: 503 });
  projectFetch(() => reply);
  catalog.confirmAssignment(threadId);
  await expect(catalog.load()).rejects.toMatchObject({ status: 503 });
  expect(catalog.sessionProject(threadId)).toEqual({
    project: null,
    projectReadMessage: "errors.couldNotLoadProjects",
  });

  reply = Response.json({ ...hidden, revision: snapshot.revision - 1 });
  await catalog.refresh();
  expect(catalog.sessionProject(threadId).projectReadMessage).toBe("errors.couldNotLoadProjects");
  expect(catalog.get(project.id)).toBe(project);

  reply = Response.json(hidden);
  await catalog.refresh();
  expect(catalog.sessionProject(threadId)).toEqual({ project: null, projectReadMessage: undefined });
  expect(catalog.get(project.id)).toBeUndefined();
});

test("a partial live summary keeps the project title until the renamed summary arrives", () => {
  const thread = {
    id: "harness:00000000-0000-4000-8000-000000000001",
    name: "",
    status: { type: "active" },
    preview: "Original question",
  };
  const catalog = createProjectCatalog({ state: { threads: [thread] } });
  catalog.apply({
    ...snapshot,
    assignments: [{ id: thread.id, projectId: project.id, name: "代码质量审查", cwd: "", updatedAt: 1 }],
  });
  expect(catalog.sessions()[0]).toMatchObject({ name: "代码质量审查", status: { type: "active" } });
  expect(thread.name).toBe("");
  thread.name = "最新标题";
  expect(catalog.sessions()[0]?.name).toBe("最新标题");
});
