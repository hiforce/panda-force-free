import { expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { apiMediaPresets, type ApiMediaPreset } from "../../src/server/creation/integration/media-executors/presets.js";
import {
  defaultMediaApiProtocols,
  mediaApiProvider,
  MediaApiProtocolRegistry,
  type MediaApiProtocol,
} from "../../src/server/creation/integration/media-executors/api-provider.js";
import {
  createApiTransport,
  discardResponse,
  headerAuth,
  imageLimit,
  readJsonPayload,
  responseBytes,
  taskPattern,
} from "../../src/server/creation/integration/media-executors/api-transport.js";
import { CreationMediaJobs } from "../../src/server/creation/integration/media-executors/jobs.js";
import { CreationMediaExecutors } from "../../src/server/creation/integration/media-executors/service.js";
import { MediaExecutorError } from "../../src/server/creation/media-executors/contracts.js";

const encoded = "iVBORw0KGgoAAAANSUhEUgAAAAIAAAAECAIAAAArjXluAAAAEElEQVR4nGP4z8AARAzYKAB3pAf53le34gAAAABJRU5ErkJggg==";
const png = Buffer.from(encoded, "base64");
const prompt = "A white square on a navy background.";
const ideogramDownload = "https://ideogram.ai/api/images/ephemeral/test.png";
const wanDownload = "https://dashscope-result-bj.oss-cn-beijing.aliyuncs.com/test.png?Expires=123";
const fluxDownload = "https://delivery.eu4.bfl.ai/results/test.png";
const fluxId = "143c171c-e221-4bf9-87dc-0ca1deb79dcc";
const fluxPoll = "https://api.eu4.bfl.ai/v1/get_result?id=" + fluxId;

type Call = {
  path: string;
  header: string;
  credential: string;
  body: object;
  reply: () => Response;
};

const payload = (data: object) => () => Response.json(data);
const raster = () => new Response(png, { headers: { "content-type": "image/png" } });
const base64Reply = payload({ data: [{ b64_json: encoded }] });

const supported: readonly {
  preset: string;
  model: string;
  checkPath?: string;
  submit: Call;
  download?: string;
}[] = [
  {
    preset: "google-image",
    model: "gemini-nano-banana-2.1",
    checkPath: "/v1beta/models/gemini-nano-banana-2.1",
    submit: {
      path: "/v1beta/interactions",
      header: "x-goog-api-key",
      credential: "fixture-key",
      body: {
        model: "gemini-nano-banana-2.1",
        input: [{ type: "text", text: prompt }],
        store: false,
        response_format: { type: "image" },
      },
      reply: payload({
        steps: [
          { type: "thought", summary: [{ type: "image", data: "discarded" }] },
          { type: "model_output", content: [{ type: "image", data: encoded }] },
        ],
      }),
    },
  },
  {
    preset: "stability-image",
    model: "sd3.5-medium",
    submit: {
      path: "/v2beta/stable-image/generate/sd3",
      header: "Authorization",
      credential: "Bearer fixture-key",
      body: { prompt, model: "sd3.5-medium", output_format: "png" },
      reply: raster,
    },
  },
  {
    preset: "stability-image",
    model: "ultra",
    submit: {
      path: "/v2beta/stable-image/generate/ultra",
      header: "Authorization",
      credential: "Bearer fixture-key",
      body: { prompt, output_format: "png" },
      reply: raster,
    },
  },
  {
    preset: "seedream-image",
    model: "doubao-seedream-5-5-261028",
    submit: {
      path: "/api/v3/images/generations",
      header: "Authorization",
      credential: "Bearer fixture-key",
      body: { prompt, model: "doubao-seedream-5-5-261028", response_format: "b64_json", stream: false, size: "2K" },
      reply: base64Reply,
    },
  },
  {
    preset: "recraft-image",
    model: "recraftv4_1",
    checkPath: "/v1/users/me",
    submit: {
      path: "/v1/images/generations",
      header: "Authorization",
      credential: "Bearer fixture-key",
      body: { prompt, model: "recraftv4_1", response_format: "b64_json", image_format: "png" },
      reply: base64Reply,
    },
  },
  {
    preset: "ideogram-image",
    model: "ideogram-4-6",
    checkPath: "/v2/image/generate/ideogram-4-6?dry_run=true",
    submit: {
      path: "/v2/image/generate/ideogram-4-6",
      header: "Api-Key",
      credential: "fixture-key",
      body: { prompt, num_images: 1 },
      reply: payload({ data: [{ url: ideogramDownload, is_image_safe: true }] }),
    },
    download: ideogramDownload,
  },
  {
    preset: "wan-image",
    model: "wan2.7-image",
    submit: {
      path: "/api/v1/services/aigc/multimodal-generation/generation",
      header: "Authorization",
      credential: "Bearer fixture-key",
      body: {
        model: "wan2.7-image",
        input: { messages: [{ role: "user", content: [{ text: prompt }] }] },
        parameters: { size: "2K", n: 1 },
      },
      reply: payload({ output: { choices: [{ message: { content: [{ image: wanDownload }] } }] } }),
    },
    download: wanDownload,
  },
  {
    preset: "fal-image",
    model: "fal-ai/flux-2-pro",
    submit: {
      path: "/fal-ai/flux-2-pro",
      header: "Authorization",
      credential: "Key fixture-key",
      body: { prompt, num_images: 1, sync_mode: true },
      reply: payload({ images: [{ url: "data:image/png;base64," + encoded }] }),
    },
  },
];

for (const fixture of supported) {
  test(`${fixture.model} registers, uses the model-specific protocol and returns original bytes`, async () => {
    const root = await mkdtemp(join(tmpdir(), "panda-image-catalog-"));
    const touched: string[] = [];
    const preset = apiMediaPresets.find((item) => item.id === fixture.preset)!;
    try {
      const send = (async (input, init) => {
        const url = new URL(String(input));
        const path = url.pathname + url.search;
        const headers = new Headers(init?.headers);
        expect(init?.redirect).toBe("error");
        touched.push(path);
        if (url.href === fixture.download) {
          expect([...headers.keys()]).toEqual([]);
          return raster();
        }
        expect(url.origin).toBe(new URL(preset.baseUrl).origin);
        expect(headers.get(fixture.submit.header)).toBe(fixture.submit.credential);
        if (path === fixture.checkPath) return Response.json({ ok: true });
        expect(init?.method).toBe("POST");
        expect(path).toBe(fixture.submit.path);
        if (init?.body instanceof FormData) {
          expect(headers.get("content-type")).toBeNull();
          expect(headers.get("accept")).toBe("image/*");
          expect(Object.fromEntries(init.body)).toEqual(fixture.submit.body);
        } else {
          expect(JSON.parse(String(init?.body))).toEqual(fixture.submit.body);
        }
        return fixture.submit.reply();
      }) as typeof fetch;
      const service = new CreationMediaExecutors(root, {}, send);
      const id = randomUUID();
      await service.save("user", { id, preset: preset.id, model: fixture.model, apiKey: "fixture-key", revision: 0 });
      const binding = await service.bind("user", { kind: "image", source: "executor", executorId: id });
      expect(binding.model).toBe(fixture.model);
      expect(await service.submit("user", binding, id, prompt, new AbortController().signal)).toEqual({
        state: "succeeded",
        bytes: png,
      });
      expect((await service.list("user")).executors[0]?.status).toBe("connected");
      expect(touched).toEqual([
        ...(fixture.checkPath ? [fixture.checkPath] : []),
        fixture.submit.path,
        ...(fixture.download ? [new URL(fixture.download).pathname + new URL(fixture.download).search] : []),
      ]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
}

test("FLUX uses the returned region after restart and never forwards its key to the download host", async () => {
  const preset = apiMediaPresets.find((item) => item.id === "flux-image")!;
  const connection = { baseUrl: preset.baseUrl, apiKey: "fixture-key" };
  const signal = new AbortController().signal;
  const input = { kind: "image", model: "flux-2-pro", prompt, id: randomUUID() } as const;
  const create = (pollingUrl: string) =>
    (async (url, init) => {
      expect(String(url)).toBe("https://api.bfl.ai/v1/flux-2-pro");
      expect(new Headers(init?.headers).get("x-key")).toBe(connection.apiKey);
      return Response.json({ id: fluxId, polling_url: pollingUrl });
    }) as typeof fetch;
  const result = await mediaApiProvider(preset, create(fluxPoll)).submit(connection, input, signal);
  expect(result).toEqual({ state: "pending", taskId: "eu4_" + fluxId });
  let polls = 0;
  const restored = mediaApiProvider(preset, (async (url, init) => {
    const headers = new Headers(init?.headers);
    expect(init?.redirect).toBe("error");
    if (String(url) === fluxDownload) {
      expect([...headers.keys()]).toEqual([]);
      return raster();
    }
    expect(String(url)).toBe(fluxPoll);
    expect(headers.get("x-key")).toBe(connection.apiKey);
    return Response.json(
      ++polls === 1
        ? { id: fluxId, status: "Generating" }
        : { id: fluxId, status: "Ready", result: { sample: fluxDownload } },
    );
  }) as typeof fetch);
  expect(await restored.poll!(connection, "eu4_" + fluxId, signal)).toEqual(result);
  expect(await restored.poll!(connection, "eu4_" + fluxId, signal)).toEqual({
    state: "succeeded",
    bytes: png,
    invocationId: fluxId,
  });
  await expect(
    mediaApiProvider(preset, create("https://api.eu4.bfl.ai.invalid/v1/get_result?id=" + fluxId)).submit(
      connection,
      input,
      signal,
    ),
  ).rejects.toMatchObject({ code: "uncertain" });
});

test("Provider-generated download URLs are restricted before the worker fetches them", async () => {
  const preset = apiMediaPresets.find((item) => item.id === "ideogram-image")!;
  let calls = 0;
  const provider = mediaApiProvider(preset, (async () => {
    calls++;
    return Response.json({ data: [{ url: "https://ideogram.ai.untrusted.invalid/image.png" }] });
  }) as typeof fetch);
  await expect(
    provider.submit(
      { baseUrl: preset.baseUrl, apiKey: "fixture-key" },
      { id: randomUUID(), kind: "image", model: "ideogram-4-6", prompt },
      new AbortController().signal,
    ),
  ).rejects.toMatchObject({ code: "invalidResult" });
  expect(calls).toBe(1);
});

test("new media API protocol registers without editing central branches and preserves uncertain receipts", async () => {
  const acmeProtocol: MediaApiProtocol = {
    id: "acme-async-image",
    create(preset, send) {
      const transport = createApiTransport({
        authHeaders: headerAuth("x-acme-token"),
        downloadHosts: preset.downloadHosts,
        send,
      });
      return {
        async check(connection, signal) {
          const response = await transport.request(connection, "/health", signal);
          discardResponse(response);
          return "connected";
        },
        async submit(connection, input, signal) {
          const response = await transport.request(connection, "/jobs", signal, {
            model: input.model,
            prompt: input.prompt,
          });
          const reply = await readJsonPayload(response, 65536, signal).catch(() => {
            throw new MediaExecutorError("uncertain");
          });
          if (typeof reply.jobId !== "string" || !taskPattern.test(reply.jobId))
            throw new MediaExecutorError("uncertain");
          return { state: "pending", taskId: reply.jobId };
        },
        async poll(connection, taskId, signal) {
          const reply = await readJsonPayload(
            await transport.request(connection, "/jobs/" + taskId, signal),
            65536,
            signal,
          );
          if (reply.status === "queued") return { state: "pending", taskId };
          if (reply.status !== "done") return { state: "failed" };
          return {
            state: "succeeded",
            bytes: await transport.download(reply.assetUrl, signal, imageLimit),
            invocationId: taskId,
          };
        },
        async cancel(connection, taskId, signal) {
          const response = await transport.request(connection, "/jobs/" + taskId + "/cancel", signal, {});
          discardResponse(response);
          return { state: "cancelled" };
        },
      };
    },
  };

  const acmePreset: ApiMediaPreset = {
    id: "acme-studio",
    protocol: "acme-async-image",
    version: 1,
    name: "Acme Studio",
    kind: "image",
    models: [{ id: "acme-v1", name: "Acme v1" }],
    baseUrl: "https://api.acme.example/v1",
    downloadHosts: ["cdn.acme.example"],
  };

  const protocols = defaultMediaApiProtocols.with(acmeProtocol);
  const root = await mkdtemp(join(tmpdir(), "panda-custom-protocol-"));
  let submitCalls = 0;
  let pollCalls = 0;
  let cancelCalls = 0;
  let failNextSubmit = false;
  const assetUrl = "https://cdn.acme.example/renders/out.png";

  try {
    const send = (async (input, init) => {
      const url = new URL(String(input));
      const headers = new Headers(init?.headers);
      if (url.href === assetUrl) {
        expect([...headers.keys()]).toEqual([]);
        return raster();
      }
      expect(headers.get("x-acme-token")).toBe("acme-secret");
      if (url.pathname === "/v1/health") return Response.json({ ok: true });
      if (url.pathname === "/v1/jobs") {
        submitCalls++;
        if (failNextSubmit) return new Response("upstream error", { status: 502 });
        return Response.json({ jobId: "acme-job-" + submitCalls });
      }
      if (url.pathname.endsWith("/cancel")) {
        cancelCalls++;
        return Response.json({ cancelled: true });
      }
      if (url.pathname.startsWith("/v1/jobs/")) {
        pollCalls++;
        return Response.json(pollCalls === 1 ? { status: "queued" } : { status: "done", assetUrl });
      }
      throw new Error("Unexpected Acme request: " + url.href);
    }) as typeof fetch;

    const executors = new CreationMediaExecutors(root, {}, send, [acmePreset], protocols);
    const executorId = randomUUID();
    const saved = await executors.save("owner", {
      id: executorId,
      name: "Acme Image",
      preset: "acme-studio",
      model: "acme-v1",
      apiKey: "acme-secret",
      revision: 0,
    });
    expect(saved.status).toBe("connected");
    const binding = await executors.bind("owner", {
      kind: "image",
      source: "executor",
      executorId: saved.id,
      model: "acme-v1",
    });

    const jobs = new CreationMediaJobs(root, executors, 10);
    const ok = await jobs.run(
      {
        owner: "owner",
        projectId: "personal",
        creationId: randomUUID(),
        inputDigest: "b".repeat(64),
        binding,
      },
      "call-ok",
      prompt,
      new AbortController().signal,
      async () => {},
    );
    expect(ok).toEqual({ bytes: png, invocationId: "acme-job-1" });
    expect(submitCalls).toBe(1);
    expect(pollCalls).toBe(2);

    expect(await executors.cancel("owner", binding, "acme-job-1", new AbortController().signal)).toEqual({
      state: "cancelled",
    });
    expect(cancelCalls).toBe(1);

    failNextSubmit = true;
    const uncertainScope = {
      owner: "owner",
      projectId: "personal",
      creationId: randomUUID(),
      inputDigest: "c".repeat(64),
      binding,
    };
    let createdJobId = "";
    await expect(
      jobs.run(
        uncertainScope,
        "call-uncertain",
        prompt,
        new AbortController().signal,
        async () => {},
        (jobId) => {
          createdJobId = jobId;
        },
      ),
    ).rejects.toMatchObject({ code: "uncertain" });
    expect(submitCalls).toBe(2);
    expect(createdJobId).toBeTruthy();

    // Subsequent status/run on the same scope must retain the awaitingConfirmation/uncertain receipt without blind resubmission.
    expect(await jobs.status(uncertainScope, createdJobId)).toBe("awaitingConfirmation");
    await expect(
      jobs.run(uncertainScope, "call-uncertain", prompt, new AbortController().signal, async () => {}),
    ).rejects.toMatchObject({ code: "uncertain" });
    expect(submitCalls).toBe(2);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("protocol registry fails closed on unknown or duplicate protocols and isolates protocol-specific download hosts", async () => {
  expect(
    () =>
      new MediaApiProtocolRegistry([
        defaultMediaApiProtocols.get("openai-images")!,
        defaultMediaApiProtocols.get("openai-images")!,
      ]),
  ).toThrow("Duplicate or invalid media API protocol");
  const unknownPreset: ApiMediaPreset = {
    id: "unknown-preset",
    protocol: "not-registered",
    version: 1,
    name: "Unknown",
    kind: "image",
    models: [{ id: "m1", name: "M1" }],
    baseUrl: "https://api.example.test/v1",
    downloadHosts: [],
  };
  expect(() => mediaApiProvider(unknownPreset)).toThrow("invalidInput");

  // BFL dynamic delivery host allowlist must not leak to unrelated protocols.
  const ideogramPreset = apiMediaPresets.find((item) => item.id === "ideogram-image")!;
  let calls = 0;
  const ideogramProvider = mediaApiProvider(ideogramPreset, (async () => {
    calls++;
    return Response.json({ data: [{ url: fluxDownload, is_image_safe: true }] });
  }) as typeof fetch);
  await expect(
    ideogramProvider.submit(
      { baseUrl: ideogramPreset.baseUrl, apiKey: "fixture-key" },
      { id: randomUUID(), kind: "image", model: "ideogram-4-6", prompt },
      new AbortController().signal,
    ),
  ).rejects.toMatchObject({ code: "invalidResult" });
  expect(calls).toBe(1);

  // Catalog-only OpenAI presets check connectivity without accepting image/video submission.
  const audioPreset = apiMediaPresets.find((item) => item.id === "openai-audio")!;
  const audioProvider = mediaApiProvider(audioPreset, (async () =>
    Response.json({ id: audioPreset.models[0]!.id })) as typeof fetch);
  expect(
    await audioProvider.check({ baseUrl: audioPreset.baseUrl, apiKey: "fixture-key" }, new AbortController().signal),
  ).toBe("connected");
  await expect(
    audioProvider.submit(
      { baseUrl: audioPreset.baseUrl, apiKey: "fixture-key" },
      { id: randomUUID(), kind: "image", model: audioPreset.models[0]!.id, prompt },
      new AbortController().signal,
    ),
  ).rejects.toMatchObject({ code: "invalidInput" });
});

test("createApiTransport preserves all valid HeadersInit forms and merges JSON, multipart and Accept headers", async () => {
  const forms: readonly [string, (apiKey: string) => HeadersInit][] = [
    ["record", (key) => ({ "x-acme-token": key })],
    ["Headers", (key) => new Headers({ "x-acme-token": key })],
    ["tuples", (key) => [["x-acme-token", key]]],
  ];
  const connection = { baseUrl: "https://api.acme.example/v1", apiKey: "secret-token" };
  for (const [, authHeaders] of forms) {
    const seen: Headers[] = [];
    const transport = createApiTransport({
      authHeaders,
      downloadHosts: ["cdn.acme.example"],
      send: (async (_url, init) => {
        seen.push(new Headers(init?.headers));
        return new Response(png, { status: 200 });
      }) as typeof fetch,
    });
    const signal = new AbortController().signal;
    discardResponse(await transport.request(connection, "/json", signal, { prompt }, { accept: "application/json" }));
    const form = new FormData();
    form.set("prompt", prompt);
    discardResponse(await transport.request(connection, "/multipart", signal, form, { accept: "image/*" }));
    await transport.download("https://cdn.acme.example/a.png", signal, imageLimit);

    expect(seen).toHaveLength(3);
    expect(seen[0]!.get("x-acme-token")).toBe("secret-token");
    expect(seen[0]!.get("content-type")).toBe("application/json");
    expect(seen[0]!.get("accept")).toBe("application/json");
    expect(seen[0]!.has("0")).toBe(false);

    expect(seen[1]!.get("x-acme-token")).toBe("secret-token");
    expect(seen[1]!.get("content-type")).toBeNull();
    expect(seen[1]!.get("accept")).toBe("image/*");
    expect(seen[1]!.has("0")).toBe(false);

    expect([...seen[2]!.keys()]).toEqual([]);
  }
});

test("responseBytes bounds fragmented streams without abort reaction buildup and requestWithAbort discards late responses", async () => {
  let emptyIndex = 0;
  const fragmented = new Response(
    new ReadableStream<Uint8Array>({
      pull(controller) {
        if (emptyIndex < 4096) {
          emptyIndex++;
          controller.enqueue(new Uint8Array(0));
          return;
        }
        if (emptyIndex === 4096) {
          emptyIndex++;
          controller.enqueue(new Uint8Array([0x2a]));
          return;
        }
        controller.close();
      },
    }),
  );
  expect(await responseBytes(fragmented, 1024 * 1024, new AbortController().signal)).toEqual(Buffer.from([0x2a]));

  let excessiveCancels = 0;
  let excessiveCount = 0;
  const excessive = new Response(
    new ReadableStream<Uint8Array>({
      pull(controller) {
        excessiveCount++;
        controller.enqueue(new Uint8Array(0));
      },
      cancel() {
        excessiveCancels++;
      },
    }),
  );
  await expect(responseBytes(excessive, 65536, new AbortController().signal)).rejects.toMatchObject({
    code: "invalidResult",
  });
  expect(excessiveCancels).toBe(1);
  expect(excessiveCount).toBeLessThanOrEqual(16385);

  let readyCancels = 0;
  let readyEmitted = 0;
  const readyAbort = new AbortController();
  const reason = new Error("abort during continuous ready stream");
  const continuous = new Response(
    new ReadableStream<Uint8Array>({
      pull(controller) {
        readyEmitted++;
        if (readyEmitted === 1) queueMicrotask(() => setTimeout(() => readyAbort.abort(reason), 0));
        controller.enqueue(new Uint8Array([1]));
      },
      cancel() {
        readyCancels++;
      },
    }),
  );
  await expect(responseBytes(continuous, 65536, readyAbort.signal)).rejects.toBe(reason);
  expect(readyCancels).toBe(1);
  expect(readyEmitted).toBeLessThan(16384);

  const started = Promise.withResolvers<void>();
  const lateResponse = Promise.withResolvers<Response>();
  const lateCancelled = Promise.withResolvers<void>();
  const lateAbort = new AbortController();
  const lateReason = new Error("caller aborted late send");
  const transport = createApiTransport({
    authHeaders: headerAuth("x-acme-token"),
    downloadHosts: [],
    send: (async () => {
      started.resolve();
      return await lateResponse.promise;
    }) as typeof fetch,
  });
  const pending = transport.request(
    { baseUrl: "https://api.acme.example/v1", apiKey: "secret-token" },
    "/jobs",
    lateAbort.signal,
    { prompt },
  );
  await started.promise;
  lateAbort.abort(lateReason);
  await expect(pending).rejects.toBe(lateReason);
  lateResponse.resolve(
    new Response(
      new ReadableStream({
        cancel() {
          lateCancelled.resolve();
        },
      }),
    ),
  );
  await lateCancelled.promise;
});
