import { expect, test } from "bun:test";
import { projectDocumentPreviewRoutes } from "../../src/server/documents/preview/routes.js";
import { DocumentError } from "../../src/server/documents/errors.js";
import { documentSpaceBodies, readDocumentSpaceBody } from "../../src/server/documents/protection.js";
import { authorizedLegacyDocumentRoutes } from "../../src/server/documents/integration/authorized-legacy-routes.js";
import { createRouter, parseJson, type Route, type RouteContext } from "../../src/server/http/router.js";
import { respondJson } from "../../src/server/http/respond.js";
import { serveRoutes } from "../support/routing-fixture.js";

test("project preview capabilities and tree dispatch await native storage selection without invoking both backends", async () => {
  for (const files of [false, true]) {
    let current = 0,
      legacy = 0,
      authorized = 0;
    const trace: string[] = [];
    const file: Route = {
        path: "/api/project-document-tree",
        method: "GET",
        guards: [
          () => {
            trace.push("file guard");
          },
        ],
        handler: async () => {
          current++;
        },
      },
      old: Route = {
        ...file,
        guards: [
          () => {
            trace.push("legacy guard");
          },
        ],
        handler: async () => {
          legacy++;
        },
      };
    const routes = projectDocumentPreviewRoutes({
      fileRoutes: [file],
      legacyRoutes: [old],
      usesFiles: async () => {
        await Bun.sleep(1);
        return files;
      },
      requireProject: () => {},
      authorizeProject: async (_ctx, id) => {
        expect(id).toBe("project");
        authorized++;
        trace.push("authorize");
      },
    });
    const dispatch = createRouter(routes);
    let body: any,
      status = 0;
    const context = {
      req: { method: "GET", headers: {} },
      url: new URL("http://fixture/api/project-documents/capabilities?project=project"),
      res: {
        writeHead(value: number) {
          status = value;
        },
        end(value: string) {
          body = JSON.parse(value);
        },
      },
    } as unknown as RouteContext;
    expect(await dispatch(context)).toBe(true);
    expect(status).toBe(200);
    expect(body.preview).toBe(files);
    expect(body.storage).toBe(files ? "files" : "legacy");
    context.url = new URL("http://fixture/api/project-document-tree?project=project");
    trace.length = 0;
    expect(await dispatch(context)).toBe(true);
    expect(trace).toEqual(["authorize", files ? "file guard" : "legacy guard"]);
    expect(current).toBe(files ? 1 : 0);
    expect(legacy).toBe(files ? 0 : 1);
    expect(authorized).toBe(2);
  }
});

test("project file routes run the scoped guards and error handler exactly once", async () => {
  const calls: string[] = [];
  const pathname = "/api/project-documents/from-template";
  const file: Route = {
    path: pathname,
    method: "POST",
    guards: [
      () => {
        calls.push("unscoped");
      },
    ],
    handler: () => {
      throw new Error("Unscoped file handler");
    },
  };
  const routes = projectDocumentPreviewRoutes({
    fileRoutes: [file],
    legacyRoutes: [],
    usesFiles: () => true,
    requireProject: () => {},
    fileRoutesFor: () => {
      calls.push("scope");
      return [
        {
          ...file,
          guards: [
            parseJson(1024),
            () => {
              calls.push("scoped guard");
            },
          ],
          handler: ({ res, json }) => {
            calls.push("handler");
            respondJson(res, 201, json);
          },
          onError: ({ res }) => {
            calls.push("scoped error");
            respondJson(res, 400, { code: "fixtureBody" });
          },
        },
      ];
    },
  });
  await serveRoutes(routes, async (base) => {
    const path = base + pathname;
    const foreign = await fetch(path, { method: "POST", body: "[", headers: { origin: "https://foreign.example" } });
    expect(foreign.status).toBe(403);
    expect(calls).toEqual([]);
    const invalid = await fetch(path, { method: "POST", body: "[", headers: { origin: base } });
    expect(invalid.status).toBe(400);
    expect(await invalid.json()).toEqual({ code: "fixtureBody" });
    expect(calls).toEqual(["scope", "scoped error"]);
    calls.length = 0;
    const valid = await fetch(path, { method: "POST", body: '{"enabled":false}', headers: { origin: base } });
    expect(valid.status).toBe(201);
    expect(await valid.json()).toEqual({ enabled: false });
    expect(calls).toEqual(["scope", "scoped guard", "handler"]);
  });
});

test("legacy document routes execute data guards after resolving and authorizing the project", async () => {
  const calls: string[] = [];
  let allowed = false;
  const routes = authorizedLegacyDocumentRoutes(
    [
      {
        path: "/api/documents/detail",
        method: "GET",
        guards: [
          () => {
            calls.push("guard");
          },
        ],
        handler: ({ res }) => respondJson(res, 200, { ok: true }),
      },
    ],
    {
      service: {
        record: () => ({ spaceId: "space" }),
        space: () => ({ projectId: "project" }),
      },
      assets: { metadata: () => ({ documentId: "doc" }) },
      placements: { get: () => ({ documentId: "doc", spaceId: "space" }) },
      languages: { list: () => [] },
    },
    async (_context, project) => {
      calls.push(project);
      if (!allowed) throw new DocumentError("notFound", 404);
    },
  );
  await serveRoutes(routes, async (base) => {
    const path = base + "/api/documents/detail?id=doc";
    expect((await fetch(path)).status).toBe(404);
    expect(calls).toEqual(["project"]);
    calls.length = 0;
    allowed = true;
    expect(await (await fetch(path)).json()).toEqual({ ok: true });
    expect(calls).toEqual(["project", "guard"]);
  });
});

test("legacy space handlers authorize the same target they receive from the route command", async () => {
  const calls: string[] = [];
  const commands = Object.values(documentSpaceBodies);
  const routes = authorizedLegacyDocumentRoutes(
    commands.map((command) => ({
      path: command.path,
      method: command.method,
      async handler({ req, res }) {
        const { target } = await readDocumentSpaceBody(req, command);
        calls.push("handler:" + target);
        respondJson(res, 200, { ok: true });
      },
    })),
    {
      service: {
        record: () => ({ spaceId: "owned-one" }),
        space: (id) => ({ projectId: id }),
      },
      assets: { metadata: () => ({ documentId: "doc" }) },
      placements: { get: () => ({ documentId: "doc", spaceId: "owned-one" }) },
      languages: { list: () => [] },
    },
    async (_context, project) => {
      calls.push("authorize:" + project);
    },
  );
  await serveRoutes(routes, async (base) => {
    for (const command of commands) {
      const response = await fetch(base + command.path + "?id=owned-one", {
        method: command.method,
        headers: { origin: base },
        body: JSON.stringify({ [command.key]: "owned-two" }),
      });
      expect(response.status).toBe(200);
      expect(calls.splice(0)).toEqual(["authorize:owned-two", "handler:owned-two"]);
    }
  });
});

test("legacy placement cleanup still requires authorization for the trashed original and its destination", async () => {
  const calls: string[] = [];
  const allowed = new Set(["target-project"]);
  const path = "/api/document-placements/detail";
  const routes = authorizedLegacyDocumentRoutes(
    [{ path, method: "DELETE", handler: ({ res }) => respondJson(res, 200, { ok: true }) }],
    {
      service: {
        record(_id, options) {
          if (!options?.includeTrashed) throw new DocumentError("notFound", 404);
          return { spaceId: "source-space" };
        },
        space(id) {
          return { projectId: id === "source-space" ? "source-project" : "target-project" };
        },
      },
      assets: { metadata: () => ({ documentId: "original" }) },
      placements: { get: () => ({ documentId: "original", spaceId: "target-space" }) },
      languages: { list: () => [] },
    },
    async ({ req }, project) => {
      calls.push(project);
      expect(req.method).toBe("DELETE");
      if (!allowed.has(project)) throw new DocumentError("notFound", 404);
    },
  );
  await serveRoutes(routes, async (base) => {
    const remove = () => fetch(base + path + "?id=saved", { method: "DELETE", headers: { origin: base } });
    expect((await remove()).status).toBe(404);
    expect(calls.splice(0)).toEqual(["source-project"]);
    allowed.delete("target-project");
    allowed.add("source-project");
    expect((await remove()).status).toBe(404);
    expect(calls.splice(0)).toEqual(["source-project", "target-project"]);
    allowed.add("target-project");
    expect((await remove()).status).toBe(200);
    expect(calls).toEqual(["source-project", "target-project"]);
  });
});

test("tree writes enforce the selected backend's body limit after outer authorization", async () => {
  const pathname = "/api/project-document-tree/actions";
  for (const files of [false, true]) {
    const calls: string[] = [];
    const tree = (name: string): Route => ({
      path: pathname,
      method: "POST",
      guards: [
        () => {
          calls.push(name);
        },
        parseJson(8192),
      ],
      handler: ({ res, json }) => respondJson(res, 200, json),
      onError: ({ res }) => respondJson(res, 413, { code: name }),
    });
    const routes = projectDocumentPreviewRoutes({
      fileRoutes: [tree("files")],
      legacyRoutes: [tree("legacy")],
      usesFiles: () => files,
      requireProject: () => {},
      authorizeProject: async (_context, project) => {
        calls.push(project);
      },
    });
    await serveRoutes(routes, async (base) => {
      const wrongMethod = await fetch(base + pathname);
      expect(wrongMethod.status).toBe(405);
      expect(wrongMethod.headers.get("allow")).toBe("POST");
      expect(calls).toEqual([]);

      const body = '{"projectId":"project","value":false}';
      const valid = await fetch(base + pathname, { method: "POST", headers: { origin: base }, body });
      expect(valid.status).toBe(200);
      expect(await valid.json()).toEqual({ projectId: "project", value: false });
      const selected = files ? "files" : "legacy";
      expect(calls).toEqual(["project", selected]);

      calls.length = 0;
      const oversized = await fetch(base + pathname, {
        method: "POST",
        headers: { origin: base },
        body: body.padEnd(8193),
      });
      expect(oversized.status).toBe(413);
      expect(await oversized.json()).toEqual({ code: selected });
      expect(calls).toEqual(["project", selected]);
    });
  }
});

test("linked legacy documents resolve every used project before authorizing each distinct project in order", async () => {
  const calls: string[] = [];
  let allowSecond = false;
  const routes = authorizedLegacyDocumentRoutes(
    [
      {
        path: "/api/document-languages",
        method: "GET",
        handler: ({ res }) => {
          calls.push("handler");
          respondJson(res, 200, { ok: true });
        },
      },
    ],
    {
      service: {
        record(id) {
          calls.push("record:" + id);
          return { spaceId: id === "translation" ? "space-b" : "space-a" };
        },
        space(id) {
          calls.push("space:" + id);
          return { projectId: id === "space-b" ? "project-b" : "project-a" };
        },
      },
      assets: { metadata: () => ({ documentId: "primary" }) },
      placements: { get: () => ({ documentId: "primary", spaceId: "space-a" }) },
      languages: {
        list(id) {
          calls.push("languages:" + id);
          return [{ id: "translation" }, { id: "duplicate" }];
        },
      },
    },
    async (_context, project) => {
      calls.push("authorize:" + project);
      if (project === "project-b" && !allowSecond) throw new DocumentError("notFound", 404);
    },
  );
  const resolution = [
    "record:primary",
    "space:space-a",
    "languages:primary",
    "record:translation",
    "space:space-b",
    "record:duplicate",
    "space:space-a",
    "authorize:project-a",
    "authorize:project-b",
  ];
  await serveRoutes(routes, async (base) => {
    const path = base + "/api/document-languages?id=primary";
    expect((await fetch(path)).status).toBe(404);
    expect(calls).toEqual(resolution);
    calls.length = 0;
    allowSecond = true;
    expect(await (await fetch(path)).json()).toEqual({ ok: true });
    expect(calls).toEqual([...resolution, "handler"]);
  });
});
