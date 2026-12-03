import { expect, test } from "bun:test";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { RequestBodyError } from "../../src/server/http/body.js";
import { respondJson } from "../../src/server/http/respond.js";
import { routePath } from "../../src/server/http/route-path.js";
import { createRouter, parseJson } from "../../src/server/http/router.js";

test("named route segments preserve method precedence and authenticate before parsing a bounded body", async () => {
  const pattern = routePath("/api/projects/:project/work/:id?", {
    project: (value) => /^[a-z0-9-]{1,16}$/.test(value),
    id: (value) => /^\d+$/.test(value),
  });
  const denied = new Error("Denied");
  const dispatch = createRouter([
    {
      path: pattern,
      method: ["POST", "PATCH"],
      guards: [
        ({ req }) => {
          if (req.headers.origin !== "https://example.test") throw denied;
        },
        parseJson(64),
      ],
      handler: ({ res, params, json }) => respondJson(res, 200, { params, json }),
      onError: ({ res }, error) => {
        if (error === denied) return respondJson(res, 403, {});
        if (error instanceof RequestBodyError) return respondJson(res, error.status, {});
        throw error;
      },
    },
    { path: () => true, handler: ({ res }) => respondJson(res, 404, {}) },
  ]);
  const server = createServer((req, res) => void dispatch({ req, res, url: new URL(req.url ?? "/", "http://local") }));
  try {
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const base = "http://127.0.0.1:" + (server.address() as AddressInfo).port;
    const root = base + "/api/projects/test-project/work";
    const method = await fetch(root);
    expect(method.status).toBe(405);
    expect(method.headers.get("allow")).toBe("POST, PATCH");
    expect((await fetch(root, { method: "POST", body: "[" })).status).toBe(403);
    const headers = { origin: "https://example.test" };
    expect((await fetch(root, { method: "POST", body: "[", headers })).status).toBe(400);
    expect((await fetch(root, { method: "POST", body: "x".repeat(65), headers })).status).toBe(413);
    expect((await fetch(root + "/", { method: "POST", headers })).status).toBe(404);
    expect((await fetch(root + "/%31", { method: "POST", headers })).status).toBe(404);
    expect((await fetch(root + "/1/2", { method: "POST", headers })).status).toBe(404);
    const result = await fetch(root + "/1", { method: "PATCH", body: '{"enabled":false}', headers });
    expect(result.status).toBe(200);
    expect(await result.json()).toEqual({ params: { project: "test-project", id: "1" }, json: { enabled: false } });
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
