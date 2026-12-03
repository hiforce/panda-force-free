import { expect, test } from "bun:test";
import { request } from "node:http";
import { gunzipSync } from "node:zlib";
import { contentAccessRoutes } from "../../src/server/content-access/integration/routes.js";
import { gadgetRoutes } from "../../src/server/gadget/routes.js";
import { harnessRoutes } from "../../src/server/harness/routes.js";
import { applicationRuntimeRoutes } from "../../src/server/engines/application-tools/runtime-routes.js";
import { notificationRoutes } from "../../src/server/notifications/routes.js";
import { GadgetError } from "../../src/shared/gadget/contracts.js";
import { remoteConnectionRoutes } from "../../src/server/remote-terminal/routes.js";
import { RemoteError } from "../../src/server/remote-terminal/errors.js";
import { recordLocalIdentity } from "../../src/server/auth/users/identity.js";
import { REMOTE_CONNECTIONS_PATH } from "../../src/shared/workspace-tools/remote.js";
import { engineRpcRoute } from "../../src/server/application/engine-rpc-route.js";
import { storageBrowserRoutes } from "../../src/server/object-storage/browser-routes.js";
import { storageBrowserDownloadPath } from "../../src/shared/workspace-tools/storage-browser.js";
import { serveRoutes } from "../support/routing-fixture.js";

test("notification reads check origin and owner before the body, even when the query is invalid", async () => {
  let owners = 0;
  let authorized = false;
  const center = {
    read() {
      return false;
    },
  };
  const routes = notificationRoutes(center as unknown as Parameters<typeof notificationRoutes>[0], () => {
    owners++;
    if (!authorized) throw new Error("Missing identity");
    return "owner";
  });
  await serveRoutes(routes, async (base) => {
    const path = base + "/api/notifications/read?unexpected=1";
    const body = "{}".padEnd(2049);
    const foreign = await fetch(path, { method: "POST", body, headers: { origin: "https://foreign.example" } });
    expect(foreign.status).toBe(403);
    expect(await foreign.json()).toMatchObject({ messageId: "notifications.identityRequired" });
    expect(owners).toBe(0);
    const denied = await fetch(path, { method: "POST", body, headers: { origin: base } });
    expect(denied.status).toBe(403);
    expect(owners).toBe(1);
    authorized = true;
    const oversized = await fetch(path, { method: "POST", body, headers: { origin: base } });
    expect(oversized.status).toBe(413);
    expect(await oversized.json()).toMatchObject({ messageId: "notifications.invalidRequest" });
  });
});

test("content grants resolve the owner before requiring an explicit same-origin write", async () => {
  let owners = 0;
  let writes = 0;
  const reports: unknown[] = [];
  const routes = contentAccessRoutes(
    {
      view() {},
      grants() {},
      async set() {
        writes++;
        return { changed: true };
      },
    },
    {
      owner() {
        owners++;
        return "owner";
      },
      report(error) {
        reports.push(error);
      },
    },
  );
  await serveRoutes(routes, async (base) => {
    const path = base + "/api/content-access/grants";
    const options = { method: "PUT", body: "{}".padEnd(4097) };
    const responses = [
      await fetch(path, options),
      await fetch(path, { ...options, headers: { origin: "https://foreign.example" } }),
      await fetch(path + "?project=wrong", { ...options, headers: { origin: base } }),
    ];
    for (const response of responses) {
      expect(response.status).toBe(403);
      expect(await response.json()).toEqual({ code: "forbidden" });
    }
    expect(owners).toBe(3);
    const oversized = await fetch(path, { ...options, headers: { origin: base } });
    expect(oversized.status).toBe(400);
    expect(await oversized.json()).toEqual({ code: "invalidInput" });
    expect(reports).toEqual([]);
    expect(writes).toBe(0);
    const saved = await fetch(path, { ...options, body: "{}", headers: { origin: base } });
    expect(await saved.json()).toEqual({ changed: true });
    expect(writes).toBe(1);
  });
});

test("gadget dispatch cancels on disconnect and preserves its nested error response and retry header", async () => {
  const started = Promise.withResolvers<AbortSignal>();
  const settled = Promise.withResolvers<void>();
  let owners = 0;
  let invocations = 0;
  const service = {
    registry: {
      async invoke(_kind: string, _gadget: string, _name: string, options: { signal: AbortSignal }) {
        invocations++;
        if (invocations === 1) {
          started.resolve(options.signal);
          if (!options.signal.aborted)
            await new Promise<void>((done) => options.signal.addEventListener("abort", () => done(), { once: true }));
          settled.resolve();
          return null;
        }
        throw new GadgetError("unavailable", 503);
      },
    },
  };
  const routes = gadgetRoutes(service as unknown as Parameters<typeof gadgetRoutes>[0], () => {
    owners++;
    return "owner";
  });
  await serveRoutes(routes, async (base) => {
    const path = base + "/api/gadgets/actions";
    const body = JSON.stringify({ gadget: "fixture", name: "test", instanceId: "example" });
    const foreign = await fetch(path, { method: "POST", body, headers: { origin: "https://foreign.example" } });
    expect(foreign.status).toBe(403);
    expect(await foreign.json()).toEqual({ error: { code: "forbidden", messageId: "gadget.forbidden" } });
    expect(owners).toBe(1);
    expect(invocations).toBe(0);
    const client = request(path, { method: "POST", headers: { origin: base, "content-length": body.length } });
    client.on("error", started.reject);
    try {
      client.end(body);
      const signal = await started.promise;
      expect(signal.aborted).toBe(false);
      client.destroy();
      await settled.promise;
      expect(signal.aborted).toBe(true);
    } finally {
      client.destroy();
    }
    const unavailable = await fetch(path, { method: "POST", body, headers: { origin: base } });
    expect(unavailable.status).toBe(503);
    expect(unavailable.headers.get("retry-after")).toBe("1");
    expect(await unavailable.json()).toEqual({ error: { code: "unavailable", messageId: "gadget.unavailable" } });
    expect(invocations).toBe(2);
    const unknown = base + "/api/gadgets/unknown";
    const method = await fetch(unknown, { method: "DELETE", headers: { origin: base } });
    expect(method.status).toBe(405);
    expect(method.headers.get("allow")).toBe("GET, POST, PUT");
    const missing = await fetch(unknown, { method: "PUT", headers: { origin: base }, body: "{}" });
    expect(missing.status).toBe(404);
    expect(await missing.json()).toEqual({ error: { code: "missing", messageId: "gadget.missing" } });
  });
}, 10000);

test("Harness guards, request budgets and action fallthrough are preserved by the dispatcher", async () => {
  const calls: string[] = [];
  const tracked = (name: string) => async () => {
    calls.push(name);
    return {};
  };
  type Options = Parameters<typeof harnessRoutes>[0];
  const routes = harnessRoutes({
    registry: { probe: tracked("probe") } as unknown as Options["registry"],
    conversations: {
      importNative: async (
        _principal: unknown,
        threadId: string,
        runtimeId: string,
        imported: unknown,
        confirmedId?: string,
      ) => ({
        threadId,
        runtimeId,
        imported,
        confirmedId,
      }),
      delete: tracked("delete"),
      history: tracked("history"),
      steer: tracked("steer"),
      cancel: tracked("cancel"),
      configurePermission: tracked("permission"),
    } as unknown as Options["conversations"],
    diagnostics: {} as Options["diagnostics"],
    principal(context) {
      calls.push("principal");
      const administrator = context.req.headers["x-fixture-admin"] === "yes";
      return { owner: "owner", administrator } as ReturnType<Options["principal"]>;
    },
    defaultCwd: "/fixture",
    async importSession(principal) {
      if (!principal.administrator) throw new Error("Unprivileged requests cannot import");
      return { cwd: "/fixture", title: "Imported", history: [], cursor: null };
    },
    async memoryAction(_context, _principal, _id, action) {
      calls.push("memory:" + action);
      return action === "cancel" ? null : undefined;
    },
  });
  await serveRoutes(routes, async (base) => {
    const root = base + "/api/personal/harness/conversations";
    const path = root + "/session";
    const call = (path: string, method: string, body?: string) => fetch(path, { method, ...(body ? { body } : {}) });
    const unsupported = await call(path, "PUT", "{");
    expect(unsupported.status).toBe(405);
    expect(unsupported.headers.get("allow")).toBe("GET, POST, PATCH, DELETE");
    expect(calls).toEqual([]);

    const denied = await call(base + "/api/personal/harness/import", "POST", "{");
    expect(denied.status).toBe(403);
    expect(await denied.json()).toMatchObject({ messageId: "harness.errorForbidden", code: "forbidden" });
    expect((await call(base + "/api/harness-runtimes/codex/probe", "POST", "{")).status).toBe(201);
    expect(calls).toEqual(["principal", "principal", "probe"]);
    const imported = await fetch(base + "/api/personal/harness/import", {
      method: "POST",
      headers: { "x-fixture-admin": "yes" },
      body: JSON.stringify({
        threadId: "original",
        runtimeId: "grok-build",
        confirmedId: "00000000-0000-0000-0000-000000000001",
      }),
    });
    expect(imported.status).toBe(201);
    const importedParams = await imported.json();
    expect(importedParams).toMatchObject({
      threadId: "original",
      runtimeId: "grok-build",
      imported: { cursor: null },
      confirmedId: "00000000-0000-0000-0000-000000000001",
    });

    const oversized = await call(path + "/unknown", "POST", "{}".padEnd(512 * 1024 + 1));
    expect(oversized.status).toBe(503);
    expect(await oversized.json()).toMatchObject({ messageId: "harness.errorUnavailable", code: "unavailable" });
    expect((await call(path + "//", "DELETE", "{")).status).toBe(200);
    expect((await call(path + "?memoryImpact=", "DELETE", "{")).status).toBe(400);
    expect(
      (
        await call(
          path,
          "PATCH",
          JSON.stringify({ permissionMode: "default", runtimeId: "codex", revision: 1, title: "Test" }),
        )
      ).status,
    ).toBe(200);
    const canceled = await call(path + "/cancel", "POST", "{}");
    expect(canceled.status).toBe(201);
    expect(await canceled.json()).toBeNull();
    const extra = await call(path + "/steer/extra", "POST", "{}");
    expect(extra.status).toBe(404);
    const steering = JSON.stringify({ requestId: "fixture", expectedTurnId: "turn", text: "More context" });
    expect((await call(path + "//steer", "POST", steering)).status).toBe(201);
    const history = path + "/history/older?from=2026-11-01T00:00:00Z&to=2026-12-01T00:00:00Z";
    expect((await call(history, "GET")).status).toBe(200);
    expect(calls.filter((entry) => entry !== "principal")).toEqual([
      "probe",
      "delete",
      "permission",
      "memory:cancel",
      "memory:steer",
      "steer",
      "history",
    ]);
  });
}, 10000);

test("model catalog validates runtime IDs before identity and adds creation metadata only to the creation scope", async () => {
  const calls: string[] = [];
  type Port = Parameters<typeof applicationRuntimeRoutes>[0];
  const modelCatalog = {
    async discover(owner: string, runtime: string, scope: string | boolean) {
      calls.push(`discover:${owner}:${runtime}:${scope}`);
      return { id: runtime };
    },
  } as unknown as Port;
  await serveRoutes(
    applicationRuntimeRoutes(
      modelCatalog,
      () => {
        calls.push("owner");
        return "fixture";
      },
      async (owner, runtime) => {
        calls.push("creation:" + owner + ":" + runtime.id);
        return {} as Awaited<ReturnType<Parameters<typeof applicationRuntimeRoutes>[2]>>;
      },
    ),
    async (base) => {
      const prefix = base + "/api/model-catalog?runtimeId=";
      const invalid = await fetch(prefix + "%2F");
      expect(invalid.status).toBe(400);
      expect(await invalid.json()).toMatchObject({ messageId: "harness.errorInvalidInput", code: "invalidInput" });
      expect(calls).toEqual([]);
      const conversation = await fetch(prefix + "codex&scope=conversation");
      expect(await conversation.json()).toEqual({ runtime: { id: "codex" } });
      const creation = await fetch(prefix + "codex&scope=creation");
      expect(await creation.json()).toEqual({ runtime: { id: "codex", creationCapabilities: {} } });
      expect(calls).toEqual([
        "owner",
        "discover:fixture:codex:true",
        "owner",
        "discover:fixture:codex:creation",
        "creation:fixture:codex",
      ]);
    },
  );
});

test("remote connection origin and owner checks precede parsing, and only real updates revoke sessions", async () => {
  let owners = 0;
  let saves = 0;
  let revoked = 0;
  const registry = {
    async save(_owner: string, value: Record<string, unknown>) {
      if (value.denied) throw new RemoteError("denied");
      saves++;
      return { replayed: value.replay === true, connection: { id: "fixture", version: 2 } };
    },
  };
  const sessions = {
    revoke() {
      revoked++;
    },
  };
  type Inputs = Parameters<typeof remoteConnectionRoutes>;
  const routes = remoteConnectionRoutes(
    registry as unknown as Inputs[0],
    sessions as unknown as Inputs[1],
    {} as Inputs[2],
    ({ req }) => {
      owners++;
      if (req.headers["x-denied-owner"]) throw new Error("Missing owner");
      return "fixture";
    },
  ).map((route) => ({
    ...route,
    guards: [
      ({ req }) => {
        if (req.headers["x-actor"] === "member")
          recordLocalIdentity(req, { id: "member", username: "member", role: "member", owner: "member", revision: 1 });
      },
      ...(route.guards ?? []),
    ],
  }));
  await serveRoutes(routes, async (base) => {
    const path = base + REMOTE_CONNECTIONS_PATH;
    const call = (body: string, headers: Record<string, string>) => fetch(path, { method: "POST", body, headers });
    const oversized = "{}".padEnd(48 * 1024 + 1);
    expect((await call(oversized, {})).status).toBe(403);
    expect((await call(oversized, { origin: base, "x-actor": "member" })).status).toBe(403);
    expect(owners).toBe(0);
    const denied = await call(oversized, { origin: base, "x-denied-owner": "yes" });
    expect(denied.status).toBe(403);
    expect(await denied.json()).toMatchObject({ messageId: "remoteTools.denied" });
    const invalid = await call(oversized, { origin: base });
    expect(invalid.status).toBe(413);
    expect(await invalid.json()).toMatchObject({ messageId: "remoteTools.invalidInput" });
    const domainDenied = await call('{"denied":true}', { origin: base });
    expect(domainDenied.status).toBe(400);
    expect(await domainDenied.json()).toMatchObject({ messageId: "remoteTools.denied" });
    expect(saves).toBe(0);
    expect((await call("{}", { origin: base })).status).toBe(200);
    expect((await call('{"replay":true}', { origin: base })).status).toBe(200);
    expect(saves).toBe(2);
    expect(revoked).toBe(1);
  });
}, 10000);

test("engine RPC retains bounded JSON errors and the original gzip negotiation", async () => {
  const calls: unknown[] = [];
  let size = 1024;
  const reply = (length: number) => {
    const base = { type: "rpc/result", id: 1, result: "" };
    return { ...base, result: "x".repeat(length - JSON.stringify(base).length) };
  };
  await serveRoutes(
    [
      engineRpcRoute(async (message) => {
        calls.push(message);
        return reply(size);
      }),
    ],
    async (base) => {
      const path = base + "/api/rpc";
      const post = (encoding: string, input: string) =>
        new Promise<{
          status: number | undefined;
          encoding: string | undefined;
          length: string | undefined;
          vary: string | undefined;
          bytes: Buffer;
        }>((resolve, reject) => {
          const client = request(
            path,
            {
              method: "POST",
              headers: { "content-type": "application/json", "accept-encoding": encoding },
            },
            (response) => {
              const chunks: Buffer[] = [];
              response.on("data", (chunk: Buffer) => chunks.push(chunk));
              response.on("error", reject);
              response.on("end", () =>
                resolve({
                  status: response.statusCode,
                  encoding: response.headers["content-encoding"],
                  length: response.headers["content-length"],
                  vary: response.headers.vary,
                  bytes: Buffer.concat(chunks),
                }),
              );
            },
          );
          client.on("error", reject);
          client.end(input);
        });
      const input = '{"id":1,"method":"thread/list"}';
      expect((await post("gzip", "{")).status).toBe(400);
      expect((await post("gzip", "{}".padEnd(256001))).status).toBe(400);
      expect(calls).toEqual([]);
      const exact = await post("gzip", input);
      expect(exact.status).toBe(200);
      expect(exact.encoding).toBeUndefined();
      expect(exact.length).toBe("1024");
      expect(exact.vary).toBe("Accept-Encoding");
      size = 1025;
      const deflated = await post("br, gzip; q=0.5", input);
      expect(deflated.encoding).toBe("gzip");
      expect(Number(deflated.length)).toBe(deflated.bytes.length);
      expect(gunzipSync(deflated.bytes).toString()).toBe(JSON.stringify(reply(size)));
      const disabled = await post("gzip;q=0, *", input);
      expect(disabled.encoding).toBeUndefined();
      expect(disabled.length).toBe("1025");
      expect(calls).toEqual(Array(3).fill({ type: "rpc", id: 1, method: "thread/list", params: {} }));
    },
  );
});

test("storage download aborts the upstream request when the real HTTP client disconnects", async () => {
  const started = Promise.withResolvers<AbortSignal>();
  const canceled = Promise.withResolvers<void>();
  let requests = 0;
  type Options = Parameters<typeof storageBrowserRoutes>[0];
  const storage = {
    async browseConnection() {
      return {
        provider: "s3",
        name: "Fixture",
        target: {
          profile: { bucket: "fixture", prefix: "private" },
          client: {
            async browserDownload(key: string, signal: AbortSignal) {
              expect(key).toBe("private/原件.pdf");
              requests++;
              if (requests === 1) {
                started.resolve(signal);
                if (!signal.aborted) {
                  await new Promise<void>((done) => signal.addEventListener("abort", () => done(), { once: true }));
                }
                canceled.resolve();
                throw new Error("Client disconnected");
              }
              return new Response("Fixture bytes", {
                headers: { "content-length": "13" },
              });
            },
          },
        },
      };
    },
  };
  const routes = storageBrowserRoutes({
    storage: storage as unknown as Options["storage"],
    authenticationConfigured: () => true,
    administrator: () => true,
  });
  await serveRoutes(routes, async (base) => {
    const path =
      base +
      storageBrowserDownloadPath +
      "?" +
      new URLSearchParams({
        connection: "s-" + "0".repeat(40),
        file: "private/原件.pdf",
      });
    const disconnected = request(path);
    disconnected.on("error", started.reject);
    try {
      disconnected.end();
      const signal = await started.promise;
      expect(signal.aborted).toBe(false);
      disconnected.destroy();
      await canceled.promise;
      expect(signal.aborted).toBe(true);
    } finally {
      disconnected.destroy();
    }
    const result = await fetch(path);
    expect(result.status).toBe(200);
    expect(result.headers.get("cache-control")).toBe("private, no-store");
    expect(result.headers.get("content-disposition")).toContain(encodeURIComponent("原件.pdf"));
    expect(await result.text()).toBe("Fixture bytes");
    expect(requests).toBe(2);
  });
}, 10000);
