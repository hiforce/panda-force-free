import { expect, test } from "bun:test";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { EditorialError } from "../../src/server/editorial/errors.js";
import { editorialJobRoutes } from "../../src/server/editorial/integration/job-routes.js";
import { editorialRoutes } from "../../src/server/editorial/integration/routes.js";
import { createRouter } from "../../src/server/http/router.js";

test("editorial route guards preserve origin, identity and body precedence", async () => {
  const calls: string[] = [];
  const reject = async (actor: string) => {
    calls.push(actor);
    throw new EditorialError("notFound", 404);
  };
  const dispatch = createRouter([
    ...editorialRoutes({ history: reject, list: reject, prepare: reject, detail: reject, accept: reject }),
    ...editorialJobRoutes(
      { submit: reject, detail: reject, list: reject, cancel: reject, retry: reject },
      new Map(),
      () => {
        throw new Error("Rejected work must not wake the queue");
      },
    ),
  ]);
  const server = createServer(
    (req, res) =>
      void dispatch({
        req,
        res,
        url: new URL(req.url ?? "/", "http://local"),
        ...(req.headers["x-invalid-test-identity"]
          ? { idaasSession: { id: "fixture", identity: { uuid: "fixture" }, expiresAt: 0 } }
          : {}),
      }),
  );

  try {
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const base = "http://127.0.0.1:" + (server.address() as AddressInfo).port;
    const root = base + "/api/document-editorial";
    const action = root + "/jobs/action";
    const invalidIdentity = { "x-invalid-test-identity": "true" };

    for (const url of [root, root + "/jobs"]) {
      const wrongMethod = await fetch(url, { method: "PUT", headers: { origin: "https://other.example" } });
      expect(wrongMethod.status).toBe(405);
      expect(wrongMethod.headers.get("allow")).toBe("GET, POST");
      const read = await fetch(url + "?document=fixture");
      expect(read.status).toBe(404);
      expect(await read.json()).toMatchObject({ messageId: "editorial.notFound", code: "notFound" });
    }

    const post = (url: string, body: string, headers: HeadersInit = {}) =>
      fetch(url, { method: "POST", body, headers });
    const originRejected = await post(action, "[", { origin: "https://other.example" });
    expect(originRejected.status).toBe(403);
    expect(await originRejected.json()).toMatchObject({ messageId: "editorial.crossOrigin", code: "crossOrigin" });
    for (const url of [root, root + "/accept", root + "/jobs"]) {
      const identityRejected = await post(url, "[", invalidIdentity);
      expect(identityRejected.status).toBe(503);
      expect(await identityRejected.json()).toMatchObject({ messageId: "editorial.unavailable", code: "unavailable" });
    }

    for (const body of ["[", "[]"]) {
      const invalid = await post(action, body, invalidIdentity);
      expect(invalid.status).toBe(400);
      const payload = await invalid.json();
      expect(payload).toMatchObject({ messageId: "editorial.invalidInput" });
      expect(payload).not.toHaveProperty("code");
    }
    const identityRejected = await post(action, '{"id":"fixture","action":"cancel"}', invalidIdentity);
    expect(identityRejected.status).toBe(503);

    for (const [url, limit] of [
      [root, 8192],
      [root + "/jobs", 8192],
      [action, 8192],
      [root + "/accept", 65536],
    ] as const) {
      const tooLarge = await post(url, " ".repeat(limit) + "{}", { origin: base });
      expect(tooLarge.status).toBe(413);
      const body = await tooLarge.json();
      expect(body).toMatchObject({ messageId: "editorial.invalidInput" });
      expect(body).not.toHaveProperty("code");
    }

    const valid = await post(action, '{"id":"fixture","action":"cancel"}', { origin: base });
    expect(valid.status).toBe(404);
    expect(await valid.json()).toMatchObject({ messageId: "editorial.notFound", code: "notFound" });
    expect(calls).toEqual(["local-access", "local-access", "local-access"]);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
