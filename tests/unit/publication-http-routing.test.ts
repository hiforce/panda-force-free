import { expect, test } from "bun:test";
import { request } from "node:http";
import { siteBuildRoutes } from "../../src/server/builds/integration/routes.js";
import { ConnectionError } from "../../src/server/connections/errors.js";
import { accountRoutes } from "../../src/server/connections/integration/account-routes.js";
import { DeliveryError } from "../../src/server/delivery/errors.js";
import { publicationRoutes } from "../../src/server/delivery/integration/routes.js";
import { socialPublicationRoutes } from "../../src/server/delivery/integration/social-routes.js";
import { publishingRoutes } from "../../src/server/publishing/integration/routes.js";
import { serveRoutes } from "../support/routing-fixture.js";

function write(base: string, path: string, body: string, method = "POST", origin = base) {
  return fetch(base + path, { method, body, headers: { origin }, redirect: "manual" });
}
function interruptedWrite(base: string, path: string, origin: string) {
  return new Promise<number | undefined>((resolve, reject) => {
    const client = request(base + path, { method: "PUT", headers: { origin, "content-length": "65537" } });
    client.once("response", (response) => {
      response.resume();
      response.once("end", () => {
        resolve(response.statusCode);
        client.destroy();
      });
    });
    client.once("error", reject);
    client.setTimeout(2000, () => client.destroy(new Error("The route waited for an unauthorized body")));
    client.write("[");
  });
}
async function problem(response: Response, status: number, messageId: string) {
  expect(response.status).toBe(status);
  expect(await response.json()).toMatchObject({ messageId });
}
const id = "00000000-0000-4000-8000-000000000001";

test("delivery checks the method, origin, owner and connection ID before parsing", async () => {
  let owners = 0;
  let canOwn = false;
  const routes = publicationRoutes(
    {} as Parameters<typeof publicationRoutes>[0],
    {} as Parameters<typeof publicationRoutes>[1],
    {} as Parameters<typeof publicationRoutes>[2],
    {} as Parameters<typeof publicationRoutes>[3],
    () => {
      owners++;
      if (!canOwn) throw new DeliveryError("notFound", 404);
      return "publisher";
    },
  );
  await serveRoutes(routes, async (base) => {
    const path = "/api/publication-connections/credentials";
    const badMethod = await write(base, path, "[", "POST", "https://elsewhere.test");
    expect(badMethod.status).toBe(405);
    expect(badMethod.headers.get("allow")).toBe("PUT");
    await problem(
      await write(base, path, "x".repeat(65537), "PUT", "https://elsewhere.test"),
      403,
      "delivery.crossOrigin",
    );
    expect(await interruptedWrite(base, path, "https://elsewhere.test")).toBe(403);
    expect(owners).toBe(0);
    await problem(await write(base, path, "[", "PUT"), 404, "delivery.notFound");
    expect(owners).toBe(1);
    canOwn = true;
    expect(await interruptedWrite(base, path + "?id=bad", base)).toBe(400);
    await problem(await write(base, path + "?id=bad", "x".repeat(65537), "PUT"), 400, "connections.invalidInput");
    await problem(await write(base, `${path}?id=${id}`, "x".repeat(65537), "PUT"), 413, "delivery.invalidInput");
    expect(owners).toBe(4);
  });
});

test("publication lookups skip the mutation decoder and confirmation validates the fingerprint first", async () => {
  const calls: unknown[] = [];
  const workflow = {
    list(...args: unknown[]) {
      calls.push(args);
      return [];
    },
    publish(...args: unknown[]) {
      calls.push(args);
      return { id };
    },
  };
  const routes = publicationRoutes(
    {} as Parameters<typeof publicationRoutes>[0],
    {} as Parameters<typeof publicationRoutes>[1],
    {} as Parameters<typeof publicationRoutes>[2],
    workflow as unknown as Parameters<typeof publicationRoutes>[3],
    () => "publisher",
  );
  await serveRoutes(routes, async (base) => {
    const path = "/api/site-publications";
    const list = await fetch(base + path + "?space=" + id);
    expect(list.status).toBe(200);
    expect(await list.json()).toEqual({ publications: [] });
    const publish = path + "/publish";
    const fingerprint = "a".repeat(64);
    await problem(await write(base, publish, '{"id":"bad","fingerprint":"bad"}'), 400, "delivery.invalidInput");
    await problem(
      await write(base, publish, JSON.stringify({ id: "bad", fingerprint })),
      400,
      "connections.invalidInput",
    );
    const result = await write(base, publish, JSON.stringify({ id, fingerprint }));
    expect(result.status).toBe(202);
    expect(await result.json()).toEqual({ publication: { id } });
    expect(calls).toEqual([
      ["publisher", id, undefined],
      ["publisher", id, fingerprint],
    ]);
  });
});

test("social recovery checks optional service readiness before reading a body", async () => {
  const calls: unknown[] = [];
  const service = {
    prepare(actor: string, body: unknown) {
      calls.push(actor, body);
      return { id };
    },
  } as unknown as Parameters<typeof socialPublicationRoutes>[0];
  await serveRoutes(
    socialPublicationRoutes(service, () => "publisher"),
    async (base) => {
      await problem(await write(base, "/api/social-publications/recovery/adopt", "["), 503, "delivery.unavailable");
      const path = "/api/social-publications";
      await problem(await write(base, path, "x".repeat(4097)), 413, "delivery.invalidInput");
      const ok = await write(base, path, '{"confirmed":false}');
      expect(ok.status).toBe(201);
      expect(await ok.json()).toEqual({ publication: { id } });
      expect(calls).toEqual(["publisher", { confirmed: false }]);
    },
  );
});

test("site build and variant input guards keep the original status and identity order", async () => {
  let owners = 0;
  const buildService = {
    start(body: unknown, owner: unknown) {
      return { body, owner: owner ?? "legacy" };
    },
  } as unknown as Parameters<typeof siteBuildRoutes>[0];
  const routes = [
    ...siteBuildRoutes(buildService, {} as Parameters<typeof siteBuildRoutes>[1], () => {
      owners++;
      throw new ConnectionError("identityRequired", 403);
    }),
    ...publishingRoutes(
      {} as Parameters<typeof publishingRoutes>[0],
      {
        export: async () => ({ bytes: Buffer.from("artifact"), mime: "text/plain", name: "审阅.txt" }),
      } as Parameters<typeof publishingRoutes>[1],
    ),
  ];
  await serveRoutes(routes, async (base) => {
    const path = "/api/site-builds";
    await problem(await write(base, path, "x".repeat(256001)), 400, "builds.invalidInput");
    await problem(await write(base, path + "/cancel", '{"id":"bad"}'), 400, "builds.invalidInput");
    expect(owners).toBe(0);
    const started = await write(base, path, '{"value":false}');
    expect(started.status).toBe(202);
    expect(await started.json()).toEqual({ build: { body: { value: false }, owner: "legacy" } });
    expect(owners).toBe(1);
    const missingPreview = await fetch(base + path + "/preview/no-tail");
    await problem(missingPreview, 404, "builds.notFound");
    const denied = await write(base, "/api/publication-variants/review", "[", "POST", "https://elsewhere.test");
    expect(denied.status).toBe(403);
    expect(await denied.json()).toMatchObject({ messageId: "publishing.crossOrigin", code: "crossOrigin" });
    await problem(await write(base, "/api/publication-variants", "x".repeat(256001)), 413, "publishing.invalidInput");
    const exported = await fetch(base + "/api/publication-variants/export?kind=text&id=" + id, {
      headers: { origin: "https://elsewhere.test" },
    });
    expect(exported.status).toBe(200);
    expect(exported.headers.get("content-security-policy")).toBe("default-src 'none'; sandbox");
    expect(exported.headers.get("content-disposition")).toBe("attachment; filename*=UTF-8''%E5%AE%A1%E9%98%85.txt");
    expect(await exported.text()).toBe("artifact");
  });
});

test("OAuth verify-return retains form limits, owner and a same-site 303 result", async () => {
  const calls: string[] = [];
  const consent = {
    verify(owner: string, attempt: string) {
      calls.push(owner, attempt);
    },
  } as unknown as Parameters<typeof accountRoutes>[1];
  await serveRoutes(
    accountRoutes({} as Parameters<typeof accountRoutes>[0], consent, () => "publisher"),
    async (base) => {
      const path = "/api/publication-accounts/verify-return";
      await problem(
        await write(base, path, "x".repeat(1025), "POST", "https://elsewhere.test"),
        403,
        "connections.identityRequired",
      );
      await problem(await write(base, path, "x".repeat(1025)), 413, "connections.invalidInput");
      expect(calls).toEqual([]);
      const reply = await write(base, path, "id=" + id);
      expect(reply.status).toBe(303);
      expect(reply.headers.get("location")).toBe("/api/publication-accounts/authorization-result?id=" + id);
      expect(reply.headers.get("referrer-policy")).toBe("no-referrer");
      expect(calls).toEqual(["publisher", id]);
    },
  );
});

test("account JSON guards run after owner resolution and only on the mutation method", async () => {
  let owner = false;
  const calls: string[] = [];
  const accounts = {
    detail(actor: string, accountId: string) {
      calls.push(actor, accountId);
      return { id: accountId };
    },
  } as unknown as Parameters<typeof accountRoutes>[0];
  const routes = accountRoutes(accounts, {} as Parameters<typeof accountRoutes>[1], () => {
    if (!owner) throw new ConnectionError("identityRequired", 403);
    return "publisher";
  });
  await serveRoutes(routes, async (base) => {
    const path = `/api/publication-accounts/detail?id=${id}`;
    expect(await interruptedWrite(base, path, base)).toBe(403);
    expect(calls).toEqual([]);
    owner = true;
    await problem(await write(base, path, "x".repeat(8193), "PUT"), 413, "connections.invalidInput");
    const read = await fetch(base + path);
    expect(read.status).toBe(200);
    expect(await read.json()).toEqual({ account: { id } });
    expect(calls).toEqual(["publisher", id]);
  });
});
