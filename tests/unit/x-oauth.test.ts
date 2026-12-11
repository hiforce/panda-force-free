import { expect, test } from "bun:test";
import { XOAuthProvider } from "../../src/server/connections/adapters/x/oauth.js";
import { xTokens } from "../../src/server/connections/adapters/x/oauth-values.js";
import { OAuthHttp } from "../../src/server/security/oauth/http.js";
import { createPkce, pkceChallenge } from "../../src/server/security/oauth/pkce.js";
import type { OAuthJsonTransport } from "../../src/server/connections/oauth/ports.js";

const config = { clientId: "fixture-client", callbackUrl: "https://panda.example.com/api/connections/x/callback" };
const token = {
  token_type: "bearer",
  access_token: "fixture-access",
  refresh_token: "fixture-refresh",
  expires_in: 7200,
  scope: "tweet.read users.read tweet.write offline.access media.write",
};
const fakeFetch = (fn: (url: string | URL | Request, options?: RequestInit) => Promise<Response>) => fn as typeof fetch;

test("X authorization uses independent PKCE state, exact callback and no client secret in the redirect", async () => {
  expect(pkceChallenge("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk")).toBe(
    "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM",
  );
  const pkce = createPkce(),
    next = createPkce();
  expect(new Set([pkce.state, next.state, pkce.verifier, next.verifier]).size).toBe(4);
  const requests: { url: string; init: RequestInit }[] = [];
  const transport: OAuthJsonTransport = {
    request: async (url, init) => {
      requests.push({ url, init });
      return token;
    },
  };
  const provider = new XOAuthProvider({ ...config, clientSecret: "fixture-secret" }, transport, () => 1000);
  const url = new URL(provider.authorize(pkce.state, pkce.challenge));
  expect(url.origin + url.pathname).toBe("https://x.com/i/oauth2/authorize");
  expect(url.searchParams.get("code_challenge_method")).toBe("S256");
  expect(url.searchParams.get("redirect_uri")).toBe(config.callbackUrl);
  expect(url.searchParams.get("state")).toBe(pkce.state);
  expect(url.href.includes("fixture-secret") || url.href.includes(pkce.verifier)).toBe(false);
  expect(requests).toHaveLength(0);
  const tokens = await provider.exchange("fixture-code", pkce.verifier);
  expect(tokens.expiresAt).toBe(7201000);
  expect(requests[0]!.url).toBe("https://api.x.com/2/oauth2/token");
  const headers = new Headers(requests[0]!.init.headers),
    body = requests[0]!.init.body as URLSearchParams;
  expect(headers.get("authorization")).toBe("Basic " + Buffer.from("fixture-client:fixture-secret").toString("base64"));
  expect(body.get("code_verifier")).toBe(pkce.verifier);
  expect(body.get("redirect_uri")).toBe(config.callbackUrl);
  expect(body.has("client_secret") || body.has("client_id")).toBe(false);
  expect(provider.configuration).not.toBe(
    new XOAuthProvider({ ...config, clientSecret: "replacement" }, transport).configuration,
  );
  expect(tokens).not.toHaveProperty("articleEntitlement");
});

test("public clients send client ID, refresh responses retain omitted refresh tokens, and identity uses the user endpoint", async () => {
  const requests: { url: string; init: RequestInit }[] = [];
  const provider = new XOAuthProvider(
    config,
    {
      request: async (url, init) => {
        requests.push({ url, init });
        return url.endsWith("/users/me")
          ? { data: { id: "12345", username: "fixture_user", name: "Fixture User" } }
          : token;
      },
    },
    () => 1000,
  );
  const tokens = await provider.exchange("fixture-code", createPkce().verifier);
  expect(new Headers(requests[0]!.init.headers).has("authorization")).toBe(false);
  expect((requests[0]!.init.body as URLSearchParams).get("client_id")).toBe(config.clientId);
  await provider.refresh(tokens);
  expect((requests[1]!.init.body as URLSearchParams).get("grant_type")).toBe("refresh_token");
  expect((requests[1]!.init.body as URLSearchParams).get("refresh_token")).toBe(tokens.refreshToken!);
  const { refresh_token: _refresh, ...withoutRefresh } = token;
  expect(xTokens(withoutRefresh, 2000, tokens).refreshToken).toBe(tokens.refreshToken!);
  expect(await provider.identity(tokens)).toEqual({ id: "12345", username: "fixture_user", name: "Fixture User" });
  expect(requests[2]!.url).toBe("https://api.x.com/2/users/me");
  expect(new Headers(requests[2]!.init.headers).get("authorization")).toBe("Bearer fixture-access");
  await expect(provider.identity({ ...tokens, expiresAt: 999 })).rejects.toThrow("authorizationRejected");
  expect(requests).toHaveLength(3);
});

test("unsafe callback configuration, malformed token responses and invalid account identities fail closed", async () => {
  const transport: OAuthJsonTransport = { request: async () => token };
  for (const callbackUrl of [
    "javascript:alert(1)",
    "http://example.com/callback",
    "https://user:pass@example.com/callback",
    "https://example.com/callback#fragment",
    "https://example.com/callback?q=1",
  ])
    expect(() => new XOAuthProvider({ ...config, callbackUrl }, transport)).toThrow("invalidOAuthConfig");
  expect(
    new XOAuthProvider({ ...config, callbackUrl: "http://localhost:8899/api/connections/x/callback" }, transport)
      .configuration,
  ).toHaveLength(64);
  for (const changed of [
    { token_type: "mac" },
    { access_token: "bad\nheader" },
    { expires_in: -1 },
    { expires_in: 1.5 },
    { scope: "" },
    { scope: "users.read admin" },
    { refresh_token: 123 },
  ])
    expect(() => xTokens({ ...token, ...changed }, 1000)).toThrow("invalidOAuthResponse");
  const tokens = xTokens(token, 1000);
  for (const data of [
    null,
    { id: 123, username: "user", name: "User" },
    { id: "123", username: "bad/name", name: "User" },
  ]) {
    const provider = new XOAuthProvider(config, { request: async () => ({ data }) }, () => 1001);
    await expect(provider.identity(tokens)).rejects.toThrow("invalidOAuthResponse");
  }
});

test("OAuth HTTP never retries writes, follows redirects, or exposes provider error bodies", async () => {
  for (const [status, expected] of [
    [400, "authorizationRejected"],
    [401, "authorizationRejected"],
    [403, "authorizationRejected"],
    [429, "authorizationRateLimited"],
    [500, "authorizationUnavailable"],
  ] as const) {
    let calls = 0;
    const http = new OAuthHttp(
      fakeFetch(async (_url, init) => {
        calls++;
        expect(init!.redirect).toBe("error");
        return new Response("private-response-fixture", { status });
      }),
    );
    await expect(http.request("https://api.x.com/2/oauth2/token", { method: "POST" })).rejects.toThrow(expected);
    expect(calls).toBe(1);
  }
  const http = new OAuthHttp(
    fakeFetch(async () => {
      throw new Error("private-token-fixture");
    }),
  );
  await expect(http.request("https://api.x.com/2/oauth2/token", { method: "POST" })).rejects.toThrow(
    "authorizationUnavailable",
  );
});

test("OAuth HTTP bounds response size and duration and rejects non-object JSON", async () => {
  for (const body of [JSON.stringify("x".repeat(65537)), "[1,2]", "invalid-json", "null"]) {
    const http = new OAuthHttp(
      fakeFetch(async () => new Response(body, { headers: { "Content-Type": "application/json" } })),
    );
    await expect(http.request("https://api.x.com/2/oauth2/token", {})).rejects.toThrow("invalidOAuthResponse");
  }
  const json = new OAuthHttp(fakeFetch(async () => Response.json({ data: "fixture" })));
  expect(await json.request("https://api.x.com/2/users/me", {})).toEqual({ data: "fixture" });
  let calls = 0;
  const stalled = new OAuthHttp(
    fakeFetch(async (_url, init) => {
      calls++;
      return await new Promise<Response>((_resolve, reject) =>
        init!.signal!.addEventListener("abort", () => reject(Error("aborted")), { once: true }),
      );
    }),
    10,
  );
  await expect(stalled.request("https://api.x.com/2/oauth2/token", { method: "POST" })).rejects.toThrow(
    "authorizationUnavailable",
  );
  expect(calls).toBe(1);
});

test("OAuth HTTP respects pre-aborted caller signals without calling transport", async () => {
  let calls = 0;
  const http = new OAuthHttp(
    fakeFetch(async () => {
      calls++;
      return Response.json({ ok: true });
    }),
    5000,
  );
  await expect(
    http.request("https://api.x.com/2/oauth2/token", {
      method: "POST",
      signal: AbortSignal.abort(),
    }),
  ).rejects.toThrow("authorizationUnavailable");
  expect(calls).toBe(0);
});

test("OAuth HTTP cancels before deferred dispatch without invoking transport", async () => {
  let calls = 0;
  const caller = new AbortController();
  const http = new OAuthHttp(
    fakeFetch(async () => {
      calls++;
      return Response.json({ ok: true });
    }),
  );
  const pending = http.request("https://example.test/token", { method: "POST", signal: caller.signal });
  caller.abort();
  await expect(pending).rejects.toThrow("authorizationUnavailable");
  expect(calls).toBe(0);
});

test("OAuth HTTP bounds fragmented empty bodies and yields to caller cancellation", async () => {
  let parts = 0;
  let cancelled = 0;
  const stream = new ReadableStream<Uint8Array>(
    {
      pull(controller) {
        parts++;
        controller.enqueue(new Uint8Array());
      },
      cancel() {
        cancelled++;
      },
    },
    { highWaterMark: 0 },
  );
  const http = new OAuthHttp(
    fakeFetch(
      async () =>
        new Response(stream, {
          headers: { "content-type": "application/json" },
        }),
    ),
  );
  await expect(http.request("https://example.test/token", {})).rejects.toThrow("invalidOAuthResponse");
  expect(parts).toBeLessThanOrEqual(16384);
  expect(cancelled).toBe(1);
  expect(stream.locked).toBe(false);

  const caller = new AbortController();
  let reads = 0;
  const abortable = new ReadableStream<Uint8Array>(
    {
      pull(controller) {
        if (++reads === 1) setImmediate(() => caller.abort());
        controller.enqueue(new Uint8Array());
      },
    },
    { highWaterMark: 0 },
  );
  const abortHttp = new OAuthHttp(
    fakeFetch(
      async () =>
        new Response(abortable, {
          headers: { "content-type": "application/json" },
        }),
    ),
  );
  await expect(abortHttp.request("https://example.test/token", { signal: caller.signal })).rejects.toThrow(
    "authorizationUnavailable",
  );
  expect(reads).toBeLessThanOrEqual(128);
  expect(abortable.locked).toBe(false);
});

test("OAuth HTTP aborts failed response transport and releases its reader", async () => {
  let seen: AbortSignal | undefined;
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode("oversized"));
    },
  });
  const http = new OAuthHttp(
    fakeFetch(async (_url, init) => {
      seen = init?.signal ?? undefined;
      return new Response(stream, { headers: { "content-type": "application/json" } });
    }),
    5000,
    4,
  );
  await expect(http.request("https://example.test/token", {})).rejects.toThrow("invalidOAuthResponse");
  expect(seen?.aborted).toBe(true);
  expect(stream.locked).toBe(false);
});

test("OAuth HTTP propagates caller abort during send and cancels late or stalled response bodies", async () => {
  const caller = new AbortController();
  const started = Promise.withResolvers<void>();
  const lateResponse = Promise.withResolvers<Response>();
  const lateCancelled = Promise.withResolvers<void>();
  let seenSignal: AbortSignal | undefined;
  const http = new OAuthHttp(
    fakeFetch(async (_url, init) => {
      seenSignal = init?.signal ?? undefined;
      started.resolve();
      return await lateResponse.promise;
    }),
    5000,
  );
  const pending = http.request("https://api.x.com/2/oauth2/token", { method: "POST", signal: caller.signal });
  await started.promise;
  expect(seenSignal?.aborted).toBe(false);
  caller.abort();
  expect(seenSignal?.aborted).toBe(true);
  await expect(pending).rejects.toThrow("authorizationUnavailable");
  lateResponse.resolve(
    new Response(
      new ReadableStream({
        cancel() {
          lateCancelled.resolve();
        },
      }),
      { headers: { "content-type": "application/json" } },
    ),
  );
  await lateCancelled.promise;

  const bodyCaller = new AbortController();
  const reading = Promise.withResolvers<void>();
  const streamCancelled = Promise.withResolvers<void>();
  const stalledBodyHttp = new OAuthHttp(
    fakeFetch(async () => {
      const stream = new ReadableStream(
        {
          pull() {
            reading.resolve();
            return new Promise(() => {});
          },
          cancel() {
            streamCancelled.resolve();
          },
        },
        { highWaterMark: 0 },
      );
      return new Response(stream, { headers: { "content-type": "application/json" } });
    }),
    5000,
  );
  const bodyPending = stalledBodyHttp.request("https://api.x.com/2/users/me", { signal: bodyCaller.signal });
  await reading.promise;
  bodyCaller.abort();
  await expect(bodyPending).rejects.toThrow("authorizationUnavailable");
  await streamCancelled.promise;

  const raceCaller = new AbortController();
  const racePull = Promise.withResolvers<void>();
  const raceCancelled = Promise.withResolvers<void>();
  const raceHttp = new OAuthHttp(
    fakeFetch(async () => {
      const stream = new ReadableStream({
        pull() {
          racePull.resolve();
          return new Promise(() => {});
        },
        cancel() {
          raceCancelled.resolve();
        },
      });
      return new Response(stream, { headers: { "content-type": "application/json" } });
    }),
    5000,
  );
  const racePending = raceHttp.request("https://api.x.com/2/users/me", { signal: raceCaller.signal });
  await racePull.promise;
  raceCaller.abort();
  await expect(racePending).rejects.toThrow("authorizationUnavailable");
  await raceCancelled.promise;

  let okSignal: AbortSignal | undefined;
  const longLived = new AbortController();
  const okHttp = new OAuthHttp(
    fakeFetch(async (_url, init) => {
      okSignal = init?.signal ?? undefined;
      return Response.json({ ok: true });
    }),
    5000,
  );
  expect(await okHttp.request("https://api.x.com/2/users/me", { signal: longLived.signal })).toEqual({ ok: true });
  expect(okSignal?.aborted).toBe(false);
});
