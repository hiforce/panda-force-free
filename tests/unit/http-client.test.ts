import { expect, test } from "bun:test";
import { createHttpClient } from "../../src/client/core/http-client.js";
import { readAttachmentReceipt } from "../../src/client/composer/attachments.js";
import { createLifecycle } from "../../src/client/core/lifecycle.js";
import { matchesRequestOrigin } from "../../src/server/auth/origin.js";

test("authentication observes the first same-origin failure without replacing fetch; disposal cannot remove a newer observer", async () => {
  const fetch = globalThis.fetch;
  const client = createHttpClient({
    fetchImpl: async () => new Response(null, { status: 401 }),
    origin: () => "https://example.test",
  });
  let first = 0,
    second = 0;
  const unsubscribe = client.observeAuthentication(() => {
    first++;
  });
  expect((await client.request("https://example.test/api/test")).status).toBe(401);
  await Promise.resolve();
  expect(first).toBe(1);
  await client.request("https://other.test/api/test");
  expect(first).toBe(1);
  const unsubscribeNew = client.observeAuthentication(() => {
    second++;
  });
  unsubscribe();
  await client.request("https://example.test/api/test");
  await Promise.resolve();
  expect(second).toBe(1);
  unsubscribeNew();
  await client.request("https://example.test/api/test");
  expect(second).toBe(1);
  expect(globalThis.fetch).toBe(fetch);
});
test("feature lifecycle disposal removes listeners and pending timers exactly once", async () => {
  const owner = createLifecycle(),
    target = new EventTarget();
  let events = 0,
    timers = 0;
  owner.on(target, "example", () => events++);
  owner.timeout(() => timers++, 1);
  target.dispatchEvent(new Event("example"));
  owner.dispose();
  owner.dispose();
  target.dispatchEvent(new Event("example"));
  owner.timeout(() => timers++, 1);
  await Bun.sleep(10);
  expect(events).toBe(1);
  expect(timers).toBe(0);
});
test("shared origin parsing preserves strict OIDC scheme and local host policies", () => {
  expect(
    matchesRequestOrigin({
      hostHeader: "example.test",
      origin: "https://example.test",
      expectedOrigin: "https://example.test",
    }),
  ).toBe(true);
  expect(
    matchesRequestOrigin({
      hostHeader: "example.test",
      origin: "http://example.test",
      expectedOrigin: "https://example.test",
    }),
  ).toBe(false);
  expect(matchesRequestOrigin({ hostHeader: "localhost:8899", origin: "http://localhost:8899" })).toBe(true);
  for (const origin of [
    "null",
    "https://example.test/",
    "https://example.test.attacker.test",
    "https://user@example.test",
  ])
    expect(matchesRequestOrigin({ hostHeader: "example.test", origin })).toBe(false);
  expect(matchesRequestOrigin({ hostHeader: "example.test", fetchSite: "cross-site" })).toBe(false);
});

test("an authentication observer failure cannot turn a completed HTTP response into a network error", async () => {
  const client = createHttpClient({
    fetchImpl: async () => new Response(null, { status: 401 }),
    origin: () => "https://example.test",
  });
  client.observeAuthentication(() => {
    throw new Error("Observer failure");
  });
  expect((await client.request("https://example.test/api/test")).status).toBe(401);
  await Bun.sleep(0);
});

test("the JSON transport distinguishes gateway, malformed success, and network failures", async () => {
  const { HttpJsonError, readJsonResponse } = await import("../../src/client/core/http-json.js");
  await expect(readJsonResponse(new Response("<html>502 gateway error</html>", { status: 502 }))).rejects.toMatchObject(
    {
      status: 502,
      payload: null,
      reason: "invalidResponse",
    },
  );
  const denied = new Error("forbidden");
  const request = readJsonResponse(
    new Response(JSON.stringify({ error: "forbidden" }), { status: 403 }),
    (status, payload) => {
      expect(status).toBe(403);
      expect(payload).toEqual({ error: "forbidden" });
      return denied;
    },
  );
  await expect(request).rejects.toBe(denied);
  await expect(readJsonResponse(new Response("not JSON"))).rejects.toBeInstanceOf(HttpJsonError);
  await expect(readJsonResponse(new Response("not JSON"))).rejects.toMatchObject({ reason: "invalidResponse" });
  const cancelled = new DOMException("cancelled", "AbortError");
  const streamed = new Response(
    new ReadableStream({
      start(controller) {
        controller.error(cancelled);
      },
    }),
  );
  await expect(readJsonResponse(streamed)).rejects.toMatchObject({ name: "AbortError" });
});

test("HTML client errors remain ambiguous and JSON requests preserve falsy values and encoded query parameters", async () => {
  const { requestJson, readJsonResponse } = await import("../../src/client/core/http-json.js");
  await expect(
    readJsonResponse(new Response("<html>intermediary</html>", { status: 409 }), () => {
      throw new Error("Non-JSON errors must not be mapped to definitive domain errors");
    }),
  ).rejects.toMatchObject({ status: 409, reason: "invalidResponse", payload: null });
  const fetch = globalThis.fetch;
  const controller = new AbortController();
  const bodies: Array<BodyInit | null | undefined> = [];
  globalThis.fetch = Object.assign(
    async (input: RequestInfo | URL, options?: RequestInit) => {
      expect(input).toBe("/api/test?existing=1&query=a%26b+c#results");
      expect(options?.signal).toBe(controller.signal);
      expect(new Headers(options?.headers).get("content-type")).toBe("application/json");
      bodies.push(options?.body);
      return Response.json({ accepted: true });
    },
    { preconnect: fetch.preconnect },
  );
  try {
    for (const body of [false, 0, null]) {
      await requestJson("/api/test?existing=1#results", {
        method: "POST",
        body,
        query: new URLSearchParams({ query: "a&b c" }),
        signal: controller.signal,
      });
    }
  } finally {
    globalThis.fetch = fetch;
  }
  expect(bodies).toEqual(["false", "0", "null"]);
});

test("configured JSON requests keep raw uploads, cancellation and scoped error handling", async () => {
  const { createJsonRequester } = await import("../../src/client/core/http-json.js");
  const fetch = globalThis.fetch;
  const controller = new AbortController();
  const rawBody = new File([new Uint8Array([0x50, 0x4b, 0, 0xff])], "fixture.zip");
  const results: Response[] = [
    Response.json({ accepted: true }),
    Response.json({ code: "busy" }, { status: 409 }),
    new Response("<html>intermediary</html>", { status: 502 }),
  ];
  let writes = 0;
  let combinedSignal: AbortSignal | null | undefined;
  const send = createJsonRequester({
    base: "/api/fixture",
    method: "GET",
    cache: "no-store",
    timeoutMs: 2000,
    onWrite: () => {
      writes++;
    },
    error: (status, payload) => Object.assign(new Error("Domain failure"), { status, payload }),
    invalidResponse: (status) => Object.assign(new Error("Unusable response"), { status }),
  });
  globalThis.fetch = Object.assign(
    async (input: RequestInfo | URL, options?: RequestInit) => {
      expect(input).toBe("/api/fixture/upload");
      expect(options?.cache).toBe("no-store");
      expect(options?.method).toBe("POST");
      expect(options?.body).toBe(rawBody);
      expect(new Headers(options?.headers).get("content-type")).toBe("application/zip");
      combinedSignal = options?.signal;
      return results.shift()!;
    },
    { preconnect: fetch.preconnect },
  );
  try {
    const upload = () =>
      send("/upload", {
        method: "POST",
        rawBody,
        headers: { "content-type": "application/zip" },
        signal: controller.signal,
      });
    expect(await upload()).toEqual({ accepted: true });
    expect(writes).toBe(1);
    await expect(upload()).rejects.toMatchObject({ status: 409, payload: { code: "busy" } });
    await expect(upload()).rejects.toMatchObject({ status: 502, message: "Unusable response" });
    expect(writes).toBe(1);
    expect(combinedSignal?.aborted).toBe(false);
    controller.abort(new Error("Selection changed"));
    expect(combinedSignal?.reason).toBe(controller.signal.reason);
  } finally {
    globalThis.fetch = fetch;
  }
});

test("mixed transfers preserve a successful binary body and retain typed JSON failures without exposing gateway HTML", async () => {
  const { requireOkResponse } = await import("../../src/client/core/http-json.js");
  const success = new Response(new Uint8Array([0x50, 0x4b, 0x03, 0x04]));
  const domainError = () => new Error("expected download error");
  await requireOkResponse(success, domainError);
  expect(success.bodyUsed).toBe(false);
  expect(new Uint8Array(await success.arrayBuffer())).toEqual(new Uint8Array([0x50, 0x4b, 0x03, 0x04]));

  await expect(requireOkResponse(Response.json({ error: "missing" }, { status: 404 }), domainError)).rejects.toThrow(
    "expected download error",
  );
  await expect(
    requireOkResponse(new Response("<html>intermediary</html>", { status: 502 }), domainError),
  ).rejects.toMatchObject({
    status: 502,
    reason: "invalidResponse",
    payload: null,
  });
});

test("database maintenance can observe a gateway denial while original storage keeps an uncertain submission recoverable", async () => {
  const { databaseRequest } = await import("../../src/client/database/api.js");
  const { originalStorageRequest } = await import("../../src/client/original-storage/api.js");
  const previousFetch = globalThis.fetch;
  try {
    globalThis.fetch = Object.assign(
      async (_input: RequestInfo | URL, options?: RequestInit) => {
        expect(new Headers(options?.headers).get("x-panda-database-operation")).toBe("receipt-capability");
        expect(options?.signal).toBeInstanceOf(AbortSignal);
        return new Response("<html>denied</html>", { status: 403 });
      },
      { preconnect: previousFetch.preconnect },
    );
    await expect(
      databaseRequest("/operations/id", "GET", undefined, undefined, "receipt-capability"),
    ).rejects.toMatchObject({
      status: 403,
      code: "databaseUnavailable",
    });

    const mutation = { revision: 1, operationId: "id", action: "placement", mode: "local", kinds: ["image"] } as const;
    const input = { ...mutation, kinds: [...mutation.kinds] };
    const response = (fn: () => Response) =>
      (globalThis.fetch = Object.assign(async () => fn(), { preconnect: previousFetch.preconnect }));
    response(() => new Response("<html>conflict</html>", { status: 409 }));
    await expect(originalStorageRequest("", input)).rejects.toMatchObject({
      status: 409,
      reason: "invalidResponse",
      payload: null,
    });
    response(() => Response.json({ error: "gateway" }, { status: 409 }));
    await expect(originalStorageRequest("", input)).rejects.toMatchObject({ reason: "invalidResponse" });
    response(() => Response.json({ error: { code: "storageConflict" } }, { status: 409 }));
    await expect(originalStorageRequest("", input)).rejects.toMatchObject({
      status: 409,
      code: "storageConflict",
    });
    response(() => Response.json(null));
    expect(await originalStorageRequest("/operations/id")).toBeNull();
    await expect(originalStorageRequest()).rejects.toMatchObject({ status: 200, reason: "invalidResponse" });
    response(() => new Response("<html>success page</html>"));
    await expect(originalStorageRequest("/operations/id")).rejects.toMatchObject({ reason: "invalidResponse" });
    response(() => Response.json({ state: "not-saved" }));
    await expect(originalStorageRequest("/operations/id")).rejects.toMatchObject({ reason: "invalidResponse" });
    const receipt = { id: "another-id", state: "not-saved", savedRevision: null, currentRevision: 3 };
    response(() => Response.json(receipt));
    await expect(originalStorageRequest("/operations/id")).rejects.toMatchObject({ reason: "invalidResponse" });
    response(() => Response.json({ ...receipt, id: "id" }));
    await expect(originalStorageRequest("/operations/id")).resolves.toMatchObject({ state: "not-saved" });

    const settings = { schema: 1, revision: 4, mode: "local", kinds: [], profiles: [] };
    response(() => Response.json({ savedRevision: 3, settings }));
    await expect(originalStorageRequest("", input)).rejects.toMatchObject({ reason: "invalidResponse" });
    response(() => Response.json({ savedRevision: 2, settings }));
    await expect(originalStorageRequest("", input)).resolves.toMatchObject({ savedRevision: 2, settings });

    const { storageConnectionsApi } = await import("../../src/client/workspace-tools/storage-api.js");
    const rotation = {
      id: "id",
      operationId: "operation",
      credentialRevision: 1,
      credentials: { accessKeyId: "", secretAccessKey: "" },
    };
    response(() => Response.json({}));
    await expect(storageConnectionsApi.rotate(rotation)).rejects.toMatchObject({ reason: "invalidResponse" });
    response(() => Response.json({ saved: true }));
    await expect(storageConnectionsApi.rotate(rotation)).resolves.toEqual({ saved: true });
  } finally {
    globalThis.fetch = previousFetch;
  }
});

test("raw uploads require a usable local, object-storage or managed material receipt", async () => {
  const attachment = { id: "file-1", name: "file.txt", kind: "file", status: "ready" };
  for (const reference of [{ path: "/workspace/file.txt" }, { url: "/api/attachments/read?id=file-1" }]) {
    const received = { ...attachment, ...reference };
    await expect(readAttachmentReceipt(Response.json({ attachment: received }), false)).resolves.toEqual(received);
  }
  const material = { ...attachment, materialId: "material-1" };
  await expect(readAttachmentReceipt(Response.json({ attachment: material }), true)).resolves.toEqual(material);
  for (const value of [{}, attachment, { ...attachment, status: "uploading", path: "/workspace/file.txt" }]) {
    await expect(readAttachmentReceipt(Response.json({ attachment: value }), false)).rejects.toMatchObject({
      status: 200,
      reason: "invalidResponse",
    });
  }
  await expect(
    readAttachmentReceipt(Response.json({ attachment: { ...attachment, url: "/file" } }), true),
  ).rejects.toMatchObject({
    status: 200,
    reason: "invalidResponse",
  });
});

test("HTTP error classification survives separately evaluated lazy modules without accepting data payloads", async () => {
  const local = await import("../../src/client/core/http-errors.js");
  const specifier = "../../src/client/core/http-errors.ts?lazy-copy";
  const lazy = (await import(specifier)) as typeof local;
  expect(lazy.HttpJsonError).not.toBe(local.HttpJsonError);
  expect(lazy.PluginApiError).not.toBe(local.PluginApiError);
  const { hasJsonErrorStatus } = await import("../../src/client/core/http-json.js");
  const structured = new lazy.HttpJsonError(409, { messageId: "conflict" });
  expect(structured).toBeInstanceOf(local.HttpJsonError);
  expect(hasJsonErrorStatus(structured, 409)).toBe(true);
  expect(hasJsonErrorStatus(new lazy.HttpJsonError(409, null, "invalidResponse"), 409)).toBe(false);
  expect(hasJsonErrorStatus(JSON.parse('{"status":409,"payload":{}}'), 409)).toBe(false);
  expect(new lazy.PluginApiError(409, { messageId: "conflict" })).toBeInstanceOf(local.PluginApiError);
  expect(new lazy.PluginApiError(409, null)).not.toBeInstanceOf(local.HttpJsonError);
  expect(Object.assign(new Error("synthetic"), { status: 409, payload: {} })).not.toBeInstanceOf(local.PluginApiError);
  class RetryError extends local.HttpJsonError {}
  expect(new lazy.HttpJsonError(409, null)).not.toBeInstanceOf(RetryError);
  expect(new RetryError(409, null)).toBeInstanceOf(local.HttpJsonError);
});
