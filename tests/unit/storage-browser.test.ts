import { expect, spyOn, test } from "bun:test";
import { createServer } from "node:http";
import { driveBrowser, DriveTokenManager } from "../../src/server/object-storage/browser-drive.js";
import { storageBrowserRoutes } from "../../src/server/object-storage/browser-routes.js";
import type { StorageRegistration } from "../../src/server/object-storage/registration.js";
import { parseS3List } from "../../src/server/object-storage/s3-list.js";
import { storageBrowserApiPath, storageBrowserDownloadPath } from "../../src/shared/workspace-tools/storage-browser.js";

test("S3 directory lists decode object names, skip folder markers and retain the provider cursor", () => {
  const xml = `<ListBucketResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/">
    <EncodingType>url</EncodingType><IsTruncated>true</IsTruncated><NextContinuationToken>a+/=</NextContinuationToken>
    <Contents><Key>scope%2F</Key><Size>0</Size></Contents>
    <CommonPrefixes><Prefix>scope%2F%E5%9C%96%E7%89%87%2F</Prefix></CommonPrefixes>
    <Contents><Key>scope%2Ftest+%25%2B.png</Key><Size>27</Size><LastModified>2026-11-28T00:00:00Z</LastModified></Contents>
    <Contents><Key>scope%2F..%2Fprivate</Key><Size>99</Size></Contents>
  </ListBucketResult>`;
  const buffer = new TextEncoder().encode(xml);
  const page = parseS3List(buffer, "scope/");
  expect(page.next).toBe("a+/=");
  expect(page.entries).toEqual([
    { id: "scope/圖片/", name: "圖片", kind: "folder" },
    {
      id: "scope/test %+.png",
      name: "test %+.png",
      kind: "file",
      bytes: 27,
      modified: "2026-11-28T00:00:00Z",
      download: true,
    },
  ]);
  expect(() => parseS3List(buffer, "different/")).toThrow("storageIntegrity");
});

test("Drive refreshes authorized access server-side and lists, opens and downloads the permitted files", async () => {
  const calls: URL[] = [];
  const send = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    calls.push(url);
    if (url.host === "oauth2.googleapis.com") {
      expect(String(init?.body)).toContain("grant_type=refresh_token");
      return Response.json({ access_token: "fixtureToken" });
    }
    expect(url.host).toBe("www.googleapis.com");
    expect(new Headers(init?.headers).get("authorization")).toBe("Bearer fixtureToken");
    if (url.searchParams.get("alt") === "media") return new Response("fixture bytes");
    if (url.pathname.endsWith("/archive"))
      return Response.json({
        name: "Campaign",
        mimeType: "application/vnd.google-apps.folder",
        parents: ["root"],
      });
    if (url.pathname.endsWith("/file1")) return Response.json({ name: "Guide.pdf", mimeType: "application/pdf" });
    if (url.pathname.endsWith("/missing")) return Response.json({}, { status: 404 });
    expect(url.searchParams.get("q")).toBe("'archive' in parents and trashed = false");
    expect(url.searchParams.get("pageToken")).toBe("page-one");
    return Response.json({
      nextPageToken: "page-two",
      files: [
        { id: "nested", name: "Nested", mimeType: "application/vnd.google-apps.folder" },
        {
          id: "file1",
          name: "Guide.pdf",
          mimeType: "application/pdf",
          size: "13",
          capabilities: { canDownload: true },
        },
        {
          id: "doc1",
          name: "Storyboard",
          mimeType: "application/vnd.google-apps.document",
          webViewLink: "https://docs.google.com/document/d/doc1/edit",
        },
        {
          id: "bad",
          name: "Unsafe",
          mimeType: "application/vnd.google-apps.document",
          webViewLink: "https://example.com/document",
        },
      ],
    });
  }) as typeof fetch;
  const drive = await driveBrowser(
    { clientId: "fixtureId", clientSecret: "fixtureSecret", refreshToken: "fixtureRefresh" },
    send,
  );
  const page = await drive.list("archive", "page-one");
  expect(page.path).toEqual([{ id: "archive", name: "Campaign" }]);
  expect(page.next).toBe("page-two");
  expect(page.entries.map((row) => [row.name, row.kind, row.download, row.openUrl])).toEqual([
    ["Nested", "folder", undefined, undefined],
    ["Guide.pdf", "file", true, undefined],
    ["Storyboard", "file", undefined, "https://docs.google.com/document/d/doc1/edit"],
    ["Unsafe", "file", undefined, undefined],
  ]);
  const result = await drive.download("file1", AbortSignal.timeout(1000));
  expect(result.name).toBe("Guide.pdf");
  expect(await result.response.text()).toBe("fixture bytes");
  await expect(drive.download("missing", AbortSignal.timeout(1000))).rejects.toThrow("missing");
  await expect(drive.download("../archive", AbortSignal.timeout(1000))).rejects.toThrow("invalidPath");
  expect(calls.filter((url) => url.host === "oauth2.googleapis.com")).toHaveLength(1);
});

const driveSecret = { clientId: "fixtureId", clientSecret: "fixtureSecret", refreshToken: "fixtureRefresh" };

test("Drive token capacity bounds distinct refreshes while keeping existing subscribers", async () => {
  const started = Promise.withResolvers<void>();
  const gate = Promise.withResolvers<Response>();
  let calls = 0;
  const manager = new DriveTokenManager(
    (async () => {
      if (++calls === 1) {
        started.resolve();
        return gate.promise;
      }
      return Response.json({ access_token: "other-token" });
    }) as typeof fetch,
    Date.now,
    1,
  );
  const first = new AbortController();
  const pending = manager.acquire(driveSecret, first.signal);
  await started.promise;
  const second = manager.acquire(driveSecret);
  const other = { ...driveSecret, refreshToken: "other-refresh" };
  await expect(manager.acquire(other)).rejects.toThrow("unavailable");
  expect(calls).toBe(1);
  first.abort();
  await expect(pending).rejects.toThrow("authorizationUnavailable");
  gate.resolve(Response.json({ access_token: "shared-token" }));
  expect(await second).toMatchObject({ accessToken: "shared-token" });
  expect(await manager.acquire(other)).toMatchObject({ accessToken: "other-token" });
  expect(calls).toBe(2);
});

test("Drive download cancels header waits and discards late media responses", async () => {
  const started = Promise.withResolvers<void>();
  const late = Promise.withResolvers<Response>();
  const discarded = Promise.withResolvers<void>();
  const drive = await driveBrowser(driveSecret, (async (input) => {
    const url = new URL(String(input));
    if (url.host === "oauth2.googleapis.com") return Response.json({ access_token: "token" });
    if (url.searchParams.get("alt") === "media") {
      started.resolve();
      return late.promise;
    }
    return Response.json({ name: "File.txt", mimeType: "text/plain" });
  }) as typeof fetch);
  const caller = new AbortController();
  const pending = drive.download("file1", caller.signal);
  await started.promise;
  caller.abort();
  await expect(pending).rejects.toThrow();
  late.resolve(
    new Response(
      new ReadableStream({
        cancel() {
          discarded.resolve();
        },
      }),
    ),
  );
  await discarded.promise;
});

test("Drive media deadline cancels header waits and the HTTP download pipeline", async () => {
  const originalTimeout = AbortSignal.timeout;
  let deadline = new AbortController();
  const timeout = spyOn(AbortSignal, "timeout").mockImplementation((duration) =>
    duration === 15 * 60_000 ? deadline.signal : originalTimeout(duration),
  );
  const started = Promise.withResolvers<void>();
  const late = Promise.withResolvers<Response>();
  const discarded = Promise.withResolvers<void>();
  const connectionId = "33333333-3333-4333-8333-333333333333";
  const bodyCancelled = Promise.withResolvers<void>();
  const send = (async (input) => {
    const url = new URL(String(input));
    if (url.host === "oauth2.googleapis.com") return Response.json({ access_token: "token" });
    if (url.searchParams.get("alt") !== "media") return Response.json({ name: "File.txt", mimeType: "text/plain" });
    if (!deadline.signal.aborted) {
      started.resolve();
      return late.promise;
    }
    throw new Error("Unexpected request after deadline");
  }) as typeof fetch;
  try {
    const drive = await driveBrowser(driveSecret, send);
    const pending = drive.download("file1", new AbortController().signal);
    await started.promise;
    deadline.abort();
    await expect(pending).rejects.toThrow();
    late.resolve(
      new Response(
        new ReadableStream({
          cancel() {
            discarded.resolve();
          },
        }),
      ),
    );
    await discarded.promise;

    deadline = new AbortController();
    const storage = {
      async browseConnection() {
        return { provider: "google-drive", name: "Drive", account: "owner@example.test", secret: driveSecret };
      },
    } as unknown as StorageRegistration;
    const [route] = storageBrowserRoutes({
      storage,
      authenticationConfigured: () => true,
      administrator: () => true,
      send: (async (input) => {
        const url = new URL(String(input));
        if (url.searchParams.get("alt") !== "media") return send(input);
        return new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(new TextEncoder().encode("first"));
            },
            pull() {
              return new Promise(() => {});
            },
            cancel() {
              bodyCancelled.resolve();
            },
          }),
        );
      }) as typeof fetch,
    });
    const server = createServer((req, res) => {
      void route!.handler({
        req,
        res,
        url: new URL(req.url!, "http://127.0.0.1"),
        params: {},
        remoteAddress: "127.0.0.1",
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Expected TCP address");
    let response: Response | undefined;
    try {
      response = await fetch(
        `http://127.0.0.1:${address.port}${storageBrowserDownloadPath}?connection=${connectionId}&file=file1`,
      );
      const reader = response.body!.getReader();
      expect(new TextDecoder().decode((await reader.read()).value)).toBe("first");
      deadline.abort();
      await bodyCancelled.promise;
      await expect(reader.read()).rejects.toThrow();
    } finally {
      void response?.body?.cancel().catch(() => {});
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  } finally {
    timeout.mockRestore();
  }
});

test("Drive browser skips outbound requests on pre-aborted signals and propagates abort across list, download and sibling failures", async () => {
  let calls = 0;
  const countingSend = (async () => {
    calls++;
    return Response.json({ access_token: "tok" });
  }) as typeof fetch;
  await expect(driveBrowser(driveSecret, countingSend, { signal: AbortSignal.abort() })).rejects.toThrow(
    "authorizationUnavailable",
  );
  expect(calls).toBe(0);

  const okDrive = await driveBrowser(driveSecret, countingSend);
  expect(calls).toBe(1);
  await expect(okDrive.list("archive", "", AbortSignal.abort())).rejects.toThrow("authorizationUnavailable");
  await expect(okDrive.download("file1", AbortSignal.abort())).rejects.toThrow("authorizationUnavailable");
  expect(calls).toBe(1);

  const listSignals: AbortSignal[] = [];
  const bothStarted = Promise.withResolvers<void>();
  const listDrive = await driveBrowser(driveSecret, (async (input, init) => {
    const url = new URL(String(input));
    if (url.host === "oauth2.googleapis.com") return Response.json({ access_token: "tok" });
    listSignals.push(init!.signal!);
    if (listSignals.length === 2) bothStarted.resolve();
    return await new Promise<Response>((_resolve, reject) =>
      init!.signal!.addEventListener("abort", () => reject(Error("aborted")), { once: true }),
    );
  }) as typeof fetch);
  const listAbort = new AbortController();
  const pendingList = listDrive.list("folderA", "", listAbort.signal);
  await bothStarted.promise;
  expect(listSignals.every((signal) => !signal.aborted)).toBe(true);
  listAbort.abort();
  await expect(pendingList).rejects.toThrow("authorizationUnavailable");
  expect(listSignals.every((signal) => signal.aborted)).toBe(true);

  let filesSignal: AbortSignal | undefined;
  const filesStarted = Promise.withResolvers<void>();
  const siblingDrive = await driveBrowser(driveSecret, (async (input, init) => {
    const url = new URL(String(input));
    if (url.host === "oauth2.googleapis.com") return Response.json({ access_token: "tok" });
    if (url.pathname.endsWith("/missingFolder")) {
      await filesStarted.promise;
      return Response.json({}, { status: 404 });
    }
    filesSignal = init!.signal!;
    filesStarted.resolve();
    return await new Promise<Response>((_resolve, reject) =>
      init!.signal!.addEventListener("abort", () => reject(Error("aborted")), { once: true }),
    );
  }) as typeof fetch);
  await expect(siblingDrive.list("missingFolder", "")).rejects.toThrow("missing");
  expect(filesSignal?.aborted).toBe(true);

  const metaStarted = Promise.withResolvers<void>();
  let metaSignal: AbortSignal | undefined;
  let mediaCalls = 0;
  const metaDrive = await driveBrowser(driveSecret, (async (input, init) => {
    const url = new URL(String(input));
    if (url.host === "oauth2.googleapis.com") return Response.json({ access_token: "tok" });
    if (url.searchParams.get("alt") === "media") {
      mediaCalls++;
      return new Response("bytes");
    }
    metaSignal = init!.signal!;
    metaStarted.resolve();
    return await new Promise<Response>((_resolve, reject) =>
      init!.signal!.addEventListener("abort", () => reject(Error("aborted")), { once: true }),
    );
  }) as typeof fetch);
  const metaAbort = new AbortController();
  const pendingMeta = metaDrive.download("file1", metaAbort.signal);
  await metaStarted.promise;
  metaAbort.abort();
  await expect(pendingMeta).rejects.toThrow("authorizationUnavailable");
  expect(metaSignal?.aborted).toBe(true);
  expect(mediaCalls).toBe(0);
});

test("DriveTokenManager preserves shared refresh when one subscriber cancels and aborts upstream once all subscribers cancel", async () => {
  let oauthCalls = 0;
  const refreshSignals: AbortSignal[] = [];
  const refreshGates: ReturnType<typeof Promise.withResolvers<Response>>[] = [];
  const refreshStarted: ReturnType<typeof Promise.withResolvers<void>>[] = [
    Promise.withResolvers(),
    Promise.withResolvers(),
    Promise.withResolvers(),
    Promise.withResolvers(),
  ];
  const send = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    expect(url.host).toBe("oauth2.googleapis.com");
    const index = oauthCalls++;
    refreshSignals.push(init!.signal!);
    const gate = Promise.withResolvers<Response>();
    refreshGates.push(gate);
    refreshStarted[index]?.resolve();
    return await gate.promise;
  }) as typeof fetch;

  let clock = 1_000_000;
  const manager = new DriveTokenManager(send, () => clock);

  const s1 = new AbortController();
  const s2 = new AbortController();
  const p1 = manager.acquire(driveSecret, s1.signal);
  await refreshStarted[0]!.promise;
  const p2 = manager.acquire(driveSecret, s2.signal);
  await expect(manager.acquire(driveSecret, AbortSignal.abort())).rejects.toThrow("authorizationUnavailable");
  expect(oauthCalls).toBe(1);

  s1.abort();
  await expect(p1).rejects.toThrow("authorizationUnavailable");
  expect(refreshSignals[0]!.aborted).toBe(false);

  refreshGates[0]!.resolve(Response.json({ access_token: "token-v1", expires_in: 3600 }));
  expect(await p2).toMatchObject({ accessToken: "token-v1" });
  expect(await manager.acquire(driveSecret)).toMatchObject({ accessToken: "token-v1" });
  expect(oauthCalls).toBe(1);

  const rotatedSecret = { ...driveSecret, refreshToken: "rotatedRefresh" };
  const s3 = new AbortController();
  const s4 = new AbortController();
  const p3 = manager.acquire(rotatedSecret, s3.signal);
  await refreshStarted[1]!.promise;
  const p4 = manager.acquire(rotatedSecret, s4.signal);
  expect(oauthCalls).toBe(2);

  s3.abort();
  await expect(p3).rejects.toThrow("authorizationUnavailable");
  expect(refreshSignals[1]!.aborted).toBe(false);

  s4.abort();
  await expect(p4).rejects.toThrow("authorizationUnavailable");
  expect(refreshSignals[1]!.aborted).toBe(true);

  const p5 = manager.acquire(rotatedSecret);
  await refreshStarted[2]!.promise;
  expect(oauthCalls).toBe(3);
  refreshGates[1]!.resolve(Response.json({ access_token: "stale-aborted", expires_in: 3600 }));
  refreshGates[2]!.resolve(Response.json({ access_token: "token-v2", expires_in: 3600 }));
  expect(await p5).toMatchObject({ accessToken: "token-v2" });

  clock += 3_600_000;
  const p6 = manager.acquire(rotatedSecret);
  await refreshStarted[3]!.promise;
  expect(oauthCalls).toBe(4);
  refreshGates[3]!.resolve(Response.json({ access_token: "token-v3", expires_in: 3600 }));
  expect(await p6).toMatchObject({ accessToken: "token-v3" });
});

test("Drive browser invalidates cached token on early 401 or 403 so subsequent requests refresh", async () => {
  let tokenVersion = 0;
  let listAttempts = 0;
  const send = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    if (url.host === "oauth2.googleapis.com") {
      tokenVersion++;
      return Response.json({ access_token: `tok-${tokenVersion}`, expires_in: 3600 });
    }
    listAttempts++;
    const auth = new Headers(init?.headers).get("authorization");
    if (listAttempts === 1) {
      expect(auth).toBe("Bearer tok-1");
      return Response.json({}, { status: 401 });
    }
    expect(auth).toBe("Bearer tok-2");
    return Response.json({ files: [] });
  }) as typeof fetch;

  const tokens = new DriveTokenManager(send);
  const first = await driveBrowser(driveSecret, send, { tokens });
  await expect(first.list("", "")).rejects.toThrow("denied");
  expect(tokenVersion).toBe(1);

  const second = await driveBrowser(driveSecret, send, { tokens });
  expect((await second.list("", "")).entries).toEqual([]);
  expect(tokenVersion).toBe(2);
});

test("storageBrowserRoutes aborts in-flight Drive list and stalled download streams on client disconnect", async () => {
  const connectionId = "11111111-1111-4111-8111-111111111111";
  const listStarted = Promise.withResolvers<void>();
  const listAborted = Promise.withResolvers<void>();
  const streamCancelled = Promise.withResolvers<void>();
  let oauthCalls = 0;

  const send = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    if (url.host === "oauth2.googleapis.com") {
      oauthCalls++;
      return Response.json({ access_token: "route-token", expires_in: 3600 });
    }
    if (url.searchParams.get("alt") === "media") {
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new TextEncoder().encode("chunk-1"));
        },
        pull() {
          return new Promise(() => {});
        },
        cancel() {
          streamCancelled.resolve();
        },
      });
      return new Response(body, { status: 200 });
    }
    if (url.pathname.endsWith("/file1")) return Response.json({ name: "Report.pdf", mimeType: "application/pdf" });
    listStarted.resolve();
    return await new Promise<Response>((_resolve, reject) =>
      init!.signal!.addEventListener(
        "abort",
        () => {
          listAborted.resolve();
          reject(Error("aborted"));
        },
        { once: true },
      ),
    );
  }) as typeof fetch;

  const storage = {
    async browseConnection(id: string) {
      if (id !== connectionId) return null;
      return {
        provider: "google-drive" as const,
        name: "Team Drive",
        account: "owner@example.test",
        secret: driveSecret,
      };
    },
  } as unknown as StorageRegistration;

  const [route] = storageBrowserRoutes({
    storage,
    authenticationConfigured: () => true,
    administrator: () => true,
    send,
  });

  const server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    void route!.handler({
      req,
      res,
      url,
      params: {},
      remoteAddress: "127.0.0.1",
    } as Parameters<typeof route.handler>[0]);
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Expected TCP server address");
  const base = `http://127.0.0.1:${address.port}`;

  try {
    const listClient = new AbortController();
    const listFetch = fetch(`${base}${storageBrowserApiPath}?connection=${connectionId}`, {
      signal: listClient.signal,
    });
    await listStarted.promise;
    listClient.abort();
    await expect(listFetch).rejects.toThrow();
    await listAborted.promise;

    const downloadClient = new AbortController();
    const downloadResponse = await fetch(`${base}${storageBrowserDownloadPath}?connection=${connectionId}&file=file1`, {
      signal: downloadClient.signal,
    });
    expect(downloadResponse.status).toBe(200);
    const reader = downloadResponse.body!.getReader();
    const firstChunk = await reader.read();
    expect(new TextDecoder().decode(firstChunk.value)).toBe("chunk-1");
    downloadClient.abort();
    void reader.cancel().catch(() => {});
    await streamCancelled.promise;
    expect(oauthCalls).toBe(1);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test("storageBrowserRoutes keeps shared Drive token refresh alive when one concurrent client disconnects", async () => {
  const connectionId = "22222222-2222-4222-8222-222222222222";
  const oauthStarted = Promise.withResolvers<void>();
  const oauthGate = Promise.withResolvers<Response>();
  const secondEntered = Promise.withResolvers<void>();
  let browseCalls = 0;
  let oauthCalls = 0;
  let oauthSignal: AbortSignal | undefined;

  const send = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    if (url.host === "oauth2.googleapis.com") {
      oauthCalls++;
      oauthSignal = init!.signal!;
      oauthStarted.resolve();
      return await oauthGate.promise;
    }
    return Response.json({ files: [{ id: "f1", name: "Notes.txt", mimeType: "text/plain", size: "5" }] });
  }) as typeof fetch;

  const storage = {
    async browseConnection(id: string) {
      if (id !== connectionId) return null;
      browseCalls++;
      if (browseCalls === 2) secondEntered.resolve();
      return {
        provider: "google-drive" as const,
        name: "Team Drive",
        account: "owner@example.test",
        secret: driveSecret,
      };
    },
  } as unknown as StorageRegistration;

  const [route] = storageBrowserRoutes({
    storage,
    authenticationConfigured: () => true,
    administrator: () => true,
    send,
  });

  const client1Closed = Promise.withResolvers<void>();
  let requests = 0;
  const server = createServer((req, res) => {
    requests++;
    if (requests === 1) res.once("close", () => client1Closed.resolve());
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    void route!.handler({
      req,
      res,
      url,
      params: {},
      remoteAddress: "127.0.0.1",
    } as Parameters<typeof route.handler>[0]);
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Expected TCP server address");
  const base = `http://127.0.0.1:${address.port}`;

  try {
    const client1 = new AbortController();
    const req1 = fetch(`${base}${storageBrowserApiPath}?connection=${connectionId}`, { signal: client1.signal });
    await oauthStarted.promise;

    const req2 = fetch(`${base}${storageBrowserApiPath}?connection=${connectionId}`);
    await secondEntered.promise;
    await Promise.resolve();
    await Promise.resolve();
    expect(oauthCalls).toBe(1);

    client1.abort();
    await expect(req1).rejects.toThrow();
    await client1Closed.promise;
    expect(oauthSignal?.aborted).toBe(false);

    oauthGate.resolve(Response.json({ access_token: "shared-token", expires_in: 3600 }));
    const res2 = await req2;
    expect(res2.status).toBe(200);
    const body = (await res2.json()) as { entries: { name: string }[] };
    expect(body.entries.map((entry) => entry.name)).toEqual(["Notes.txt"]);
    expect(oauthCalls).toBe(1);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
