import { expect, test } from "bun:test";
import { createHash, randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import { chmod, copyFile, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mediaApiProvider } from "../../src/server/creation/integration/media-executors/api-provider.js";
import { apiMediaPresets, type ApiMediaPreset } from "../../src/server/creation/integration/media-executors/presets.js";
import { MediaCliRegistry } from "../../src/server/creation/integration/media-executors/cli-registry.js";
import { mediaExecutorCredentials } from "../../src/server/creation/integration/media-executors/credentials.js";
import { MediaExecutorRevisions } from "../../src/server/creation/integration/media-executors/executor-revisions.js";
import { SystemPluginCatalog, type SystemPluginDefinition } from "../../src/server/plugins/system-catalog.js";
import { boundExecutorPreset } from "../../src/client/executors/executor-catalog.js";
import { MediaExecutorError } from "../../src/server/creation/media-executors/contracts.js";
import { CreationMediaExecutors } from "../../src/server/creation/integration/media-executors/service.js";
import { CreationMediaJobs } from "../../src/server/creation/integration/media-executors/jobs.js";
import { creationMediaExecutorRoutes } from "../../src/server/creation/integration/media-executors/routes.js";
import { createRouter } from "../../src/server/http/router.js";
import { recordLocalIdentity } from "../../src/server/auth/users/identity.js";
import type { CreationMediaCliRegistration } from "../../src/shared/creation/media-executors.js";
import {
  mediaBrokerClient,
  readMediaBrokerToken,
  serveMediaBroker,
} from "../../src/server/creation/integration/media-executors/broker.js";
import { decodedImage } from "../../src/server/creation/integration/rendering/image-result.js";
import { harnessCreationCapabilities } from "../../src/server/harness/creation-capabilities.js";
import type { HarnessRuntimeView } from "../../src/shared/harness/contracts.js";

import { imageEvents, imageProtocol } from "../../src/server/harness/adapters/antigravity-image-cli.js";
import { resolveMedia } from "../../src/client/creation/media-controls.js";

test("Antigravity requires a completed image tool for the current conversation, even on CLI success", () => {
  const id = randomUUID();
  const init = { event: "init", conversation_id: id, init: { agent: "panda-image", tools: ["generate_image"] } };
  const transcript = (state: string, conversation_id = id) =>
    [
      init,
      { step_update: { state, conversation_id, tool_name: "generate_image" } },
      { event: "result", result: { status: "SUCCESS", conversation_id: id } },
    ]
      .map((e) => JSON.stringify(e))
      .join("\n");
  expect(imageEvents(JSON.stringify(init), false)).toBe(id);
  expect(imageEvents(transcript("DONE"), true)).toBe(id);
  expect(() => imageEvents(transcript("ERROR"), true)).toThrow();
  expect(() => imageEvents(transcript("DONE", randomUUID()), true)).toThrow();
  expect(() => imageEvents(transcript("DONE").replaceAll("generate_image", "other"), true)).toThrow();
});

test("only explicit Antigravity tool capacity refusals are safe to replay", () => {
  const id = randomUUID();
  const init = { event: "init", conversation_id: id, init: { agent: "panda-image", tools: ["generate_image"] } };
  const message =
    "image failed to generate: transport error (Unavailable, HTTP 503): No capacity available for model sample";
  const step = { conversation_id: id, step_index: 2, tool_name: "generate_image" };
  const failure = { ...step, state: "ERROR", tool_info: { error: { type: "TOOL_ERROR", message } } };
  const parse = (...steps: unknown[]) =>
    imageEvents(
      [
        init,
        ...steps.map((step_update) => ({ event: "step_update", step_update })),
        { event: "result", result: { status: "SUCCESS", conversation_id: id, response: message } },
      ]
        .map((e) => JSON.stringify(e))
        .join("\n"),
      true,
    );
  expect(() => parse({ ...step, state: "ACTIVE" }, failure)).toThrow("Provider rejected image generation");
  expect(() => parse({ ...failure, tool_info: { error: { type: "TOOL_ERROR", message: "HTTP 503" } } })).toThrow(
    "No successful image call",
  );
  expect(() => parse({ ...failure, conversation_id: randomUUID() })).toThrow("No successful image call");
  expect(() => parse({ ...step, state: "ACTIVE", step_index: 3 }, failure)).toThrow("No successful image call");
  expect(parse({ ...step, state: "DONE", step_index: 3 }, failure)).toBe(id);
});

test("native image capability requires the reviewed protocol, actual model and renderer version", async () => {
  const runtime: HarnessRuntimeView = {
    id: "grok-test",
    name: "Grok Build",
    profileId: "grok-build",
    kind: "grok-build",
    enabled: true,
    status: "ready",
    protocol: "acp/1",
    revision: 1,
    access: "administrators",
    createdAt: 0,
    updatedAt: 0,
    defaultModel: null,
    defaultEffort: null,
    deployment: "local",
    isDefault: false,
    capabilities: {
      text: true,
      imageInput: true,
      fileInput: false,
      tools: true,
      permissions: true,
      load: true,
      models: true,
      imageGeneration: "unknown",
    },
    models: [{ id: "grok", name: "Grok", efforts: [] }],
  };
  const agy = { ...runtime, kind: "antigravity", models: [{ id: "gemini-4-neon", name: "Gemini Neon", efforts: [] }] };
  expect((await harnessCreationCapabilities(agy, async () => imageProtocol, "gemini-4-neon")).nativeImage).toBe(true);
  expect(
    (
      await harnessCreationCapabilities(agy, async () => {
        throw Error("offline");
      })
    ).nativeImage,
  ).toBe(false);
  let probes = 0;
  const reviewed = async () => {
    probes++;
    return "1.0.89";
  };
  expect(await harnessCreationCapabilities(runtime, reviewed, "grok")).toMatchObject({
    nativeImageStatus: "available",
    nativeImage: true,
    imageUnderstanding: true,
    imageEditing: false,
    nativeVideo: false,
  });
  for (const variant of [
    { ...runtime, protocol: undefined },
    { ...runtime, status: "authentication" as const },
    { ...runtime, models: [] },
  ])
    expect((await harnessCreationCapabilities(variant, reviewed)).nativeImageStatus).toBe("unverified");
  expect((await harnessCreationCapabilities(runtime, reviewed, "stale-model")).nativeImage).toBe(false);
  expect(probes).toBe(1);
  expect((await harnessCreationCapabilities(runtime, async () => "1.0.90")).nativeImage).toBe(false);
  expect((await harnessCreationCapabilities({ ...runtime, kind: "claude-code" }, reviewed)).nativeImageStatus).toBe(
    "unsupported",
  );
  expect(probes).toBe(1);
});

test.each(["stability-image", "openai-image"])(
  "%s abort stops a stalled body without waiting for upstream close",
  async (presetId) => {
    const started = Promise.withResolvers<void>();
    const pending = Promise.withResolvers<void>();
    let cancelled = 0;
    const preset = apiMediaPresets.find(({ id }) => id === presetId)!;
    const provider = mediaApiProvider(
      preset,
      (async () =>
        new Response(
          new ReadableStream<Uint8Array>(
            {
              pull() {
                started.resolve();
                return pending.promise;
              },
              cancel() {
                cancelled++;
                return pending.promise;
              },
            },
            { highWaterMark: 0 },
          ),
        )) as typeof fetch,
    );
    const controller = new AbortController();
    const reason = new Error("cancelled by fixture");
    try {
      const load = provider
        .submit(
          { baseUrl: preset.baseUrl, apiKey: "fixture" },
          { id: "image-job", kind: "image", model: preset.models[0]!.id, prompt: "A square" },
          controller.signal,
        )
        .catch((error: unknown) => error);
      await started.promise;
      controller.abort(reason);
      expect(await Promise.race([load, Bun.sleep(125).then(() => null)])).toBe(reason);
      expect(cancelled).toBe(1);
    } finally {
      pending.resolve();
    }
  },
);

test("cancellation after dispatch does not write a definitive provider failure", async () => {
  const root = await mkdtemp(join(tmpdir(), "panda-creation-media-abort-"));
  const controller = new AbortController();
  const scope = {
    owner: "owner",
    projectId: "personal",
    creationId: randomUUID(),
    inputDigest: "a".repeat(64),
    binding: {
      kind: "image",
      source: "executor",
      executorId: randomUUID(),
      model: "media-image",
      preset: "openai-image",
      presetVersion: 1,
      revision: 1,
    } as const,
  };
  const jobs = new CreationMediaJobs(root, {
    async assertBound() {},
    async submit() {
      controller.abort();
      throw new MediaExecutorError("invalidResult");
    },
    async poll() {
      throw new Error("Missing provider acknowledgement");
    },
    async cancel() {
      throw new Error("Missing provider acknowledgement");
    },
  });
  let id = "";
  try {
    await expect(
      jobs.run(
        scope,
        "dispatch",
        "Draw a square",
        controller.signal,
        async () => {},
        (value) => {
          id = value;
        },
      ),
    ).rejects.toMatchObject({ code: "invalidResult" });
    expect(await jobs.status(scope, id)).toBe("awaitingConfirmation");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("executor account and version are frozen, hidden and owner-scoped", async () => {
  const root = await mkdtemp(join(tmpdir(), "panda-creation-media-scope-"));
  try {
    const calls: string[] = [],
      headers: Headers[] = [];
    const send = (async (input, init) => {
      calls.push(String(input));
      headers.push(new Headers(init?.headers));
      return Response.json({ id: "verified-model" });
    }) as typeof fetch;
    const service = new CreationMediaExecutors(root, {}, send);
    const id = randomUUID(),
      apiKey = "fixture-key";
    const inputs = { id, preset: "openai-image", apiKey, revision: 0 };
    const saved = await service.save("owner-a", inputs);
    expect(await service.save("owner-a", inputs)).toEqual(saved);
    expect(calls).toHaveLength(1);
    expect(headers[0]?.get("authorization")).toBe("Bearer " + apiKey);
    expect(JSON.stringify(await service.list("owner-a"))).not.toContain(apiKey);
    expect((await service.list("owner-b")).executors).toEqual([]);
    const choice = { kind: "image", source: "executor", executorId: id } as const;
    await expect(service.bind("owner-b", choice)).rejects.toMatchObject({ code: "notFound" });
    const binding = await service.bind("owner-a", choice);
    await expect(
      service.save("owner-a", { ...inputs, revision: 1, baseUrl: "https://unapproved.invalid" }),
    ).rejects.toMatchObject({ code: "invalidInput" });
    expect(calls).toHaveLength(1);
    await service.save("owner-a", { ...inputs, revision: 1, apiKey: "replacement-key" });
    await expect(service.assertBound("owner-a", binding)).rejects.toMatchObject({ code: "conflict" });
    await service.remove("owner-a", id, 2);
    await expect(service.bind("owner-a", choice)).rejects.toMatchObject({ code: "notFound" });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("executor models are chosen from the provider's category and retained with the connection", async () => {
  const root = await mkdtemp(join(tmpdir(), "panda-executor-catalog-"));
  try {
    const requests: string[] = [];
    const send = (async (input) => {
      requests.push(String(input));
      return Response.json({ id: "verified-model" });
    }) as typeof fetch;
    const service = new CreationMediaExecutors(root, {}, send);
    const catalog = await service.list("owner");
    expect(catalog.presets.find((preset) => preset.id === "openai-image")).toMatchObject({
      kind: "image",
      provider: "openai",
    });
    expect(catalog.presets.find((preset) => preset.id === "openai-audio")).toMatchObject({
      kind: "audio",
      provider: "openai",
    });

    const id = randomUUID(),
      media = { id, revision: 0, preset: "openai-image", apiKey: "private-key" };
    await expect(service.save("owner", { ...media, model: "gpt-6.2-sol" })).rejects.toMatchObject({
      code: "invalidInput",
    });
    expect(requests).toHaveLength(0);
    const model = "gpt-image-2.6-flare";
    const saved = await service.save("owner", { ...media, model });
    expect(await service.save("owner", { ...media, model })).toEqual(saved);
    expect(requests).toEqual(["https://api.openai.com/v1/models/" + model]);
    const restarted = new CreationMediaExecutors(root, {}, send);
    expect((await restarted.list("owner")).executors).toEqual([saved]);
    const selection = { kind: "image", source: "executor", executorId: id } as const;
    const available = { output: "image", nativeImage: "available", disabled: false } as const;
    const directory = { presets: [], executors: [saved] };
    expect(resolveMedia(available, directory).choice).toEqual({ kind: "image", source: "harness" });
    expect(resolveMedia({ ...available, media: selection }, directory).choice).toEqual(selection);
    expect(resolveMedia({ ...available, nativeImage: "unverified" }, directory).choice).toEqual(selection);
    expect(await restarted.bind("owner", selection)).toMatchObject({ model });
    await expect(restarted.bind("owner", { ...selection, model: "gpt-image-2.5-sunburst" })).rejects.toMatchObject({
      code: "invalidInput",
    });
    expect(
      await restarted.save("owner", {
        id: randomUUID(),
        revision: 0,
        preset: "openai-text",
        model: "gpt-6.2-sol",
        apiKey: "private-key",
      }),
    ).toMatchObject({ kind: "text", model: "gpt-6.2-sol" });
    const mediaOwner = createHash("sha256").update("owner").digest("hex");
    const recordDirectory = join(root, "creation-media", "owners", mediaOwner, id);
    const recordFile = (await readdir(recordDirectory)).find((entry) => entry.endsWith(".json"))!;
    const legacy = JSON.parse(await readFile(join(recordDirectory, recordFile), "utf8"));
    expect(legacy).not.toHaveProperty("model");
    expect(legacy).toMatchObject({ id, kind: "image" });

    const shared = { ...media, id: randomUUID() };
    const results = await Promise.allSettled([
      restarted.save("owner", { ...shared, model }),
      restarted.save("owner", { ...shared, preset: "openai-text", model: "gpt-6.2-sol" }),
    ]);
    expect(results.map((result) => result.status).sort()).toEqual(["fulfilled", "rejected"]);
    expect((await restarted.list("owner")).executors.filter((item) => item.id === shared.id)).toHaveLength(1);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("the restarted background worker resumes an authorized Seedance job before Harness retries", async () => {
  const root = await mkdtemp(join(tmpdir(), "panda-creation-media-resume-"));
  try {
    const video = await readFile(new URL("../support/media/preview.mp4", import.meta.url));
    const cancel = new AbortController(),
      providerCalls: string[] = [];
    let connectionChecks = 0;
    const send = (async (input, init) => {
      const url = new URL(String(input));
      if (url.pathname.endsWith("/tasks") && init?.method === "GET") {
        connectionChecks++;
        expect(url.searchParams.get("page_size")).toBe("1");
        return ["Bearer fixture-key", "Bearer rotated-fixture-key"].includes(
          new Headers(init.headers).get("authorization") ?? "",
        )
          ? Response.json({ items: [] })
          : new Response(null, { status: 401 });
      }
      if (url.host === "ark-acg-cn-beijing.tos-cn-beijing.volces.com") {
        expect(new Headers(init?.headers).has("authorization")).toBe(false);
        return new Response(video);
      }
      providerCalls.push(String(init?.method));
      if (init?.method === "POST") return Response.json({ id: "cgt-fixture" });
      if (!cancel.signal.aborted) {
        cancel.abort();
        return Response.json({ id: "cgt-fixture", status: "running" });
      }
      return Response.json({
        id: "cgt-fixture",
        status: "succeeded",
        content: { video_url: "https://ark-acg-cn-beijing.tos-cn-beijing.volces.com/result" },
      });
    }) as typeof fetch;
    const service = new CreationMediaExecutors(root, {}, send);
    const id = randomUUID();
    await expect(
      service.save("owner-a", { id, preset: "seedance-video", apiKey: "invalid-key", revision: 0 }),
    ).rejects.toMatchObject({ code: "authentication" });
    expect(
      (await service.save("owner-a", { id, preset: "seedance-video", apiKey: "fixture-key", revision: 0 })).status,
    ).toBe("unverified");
    expect(connectionChecks).toBe(2);
    expect(providerCalls).toEqual([]);
    const binding = await service.bind("owner-a", { kind: "video", source: "executor", executorId: id });
    const job = {
      owner: "owner-a",
      creationId: randomUUID(),
      projectId: "project-a",
      inputDigest: "a".repeat(64),
      binding,
    };
    const ledger = join(root, "ledger"),
      authorize = async () => {};
    let jobId: string | undefined;
    await expect(
      new CreationMediaJobs(ledger, service, 1).run(job, "slot", "Prompt", cancel.signal, authorize, (id) => {
        jobId = id;
      }),
    ).rejects.toBeDefined();
    if (!jobId) throw Error("Missing durable media job ID");
    const resumed = new CreationMediaJobs(ledger, service, 1);
    expect(await resumed.existingId(job, "slot", "Prompt")).toBe(jobId);
    expect(await resumed.status(job, jobId)).toBe("generating");
    await expect(resumed.status({ ...job, owner: "owner-b" }, jobId)).rejects.toMatchObject({
      code: "notFound",
    });
    await expect(resumed.status({ ...job, creationId: randomUUID() }, jobId)).rejects.toMatchObject({
      code: "notFound",
    });
    await expect(resumed.status(job, "0".repeat(64))).rejects.toMatchObject({ code: "notFound" });
    await expect(resumed.run(job, "slot", "Other prompt", AbortSignal.timeout(500), authorize)).rejects.toMatchObject({
      code: "conflict",
    });
    await expect(
      resumed.run({ ...job, creationId: randomUUID() }, "slot", "Prompt", AbortSignal.timeout(500), authorize),
    ).rejects.toMatchObject({
      code: "conflict",
    });
    const checked = Promise.withResolvers<void>(),
      diagnostics: unknown[] = [];
    let canRecover = false;
    resumed.start(
      async (scope) => {
        expect(scope).toEqual(job);
        checked.resolve();
        return canRecover;
      },
      (error) => diagnostics.push(error),
    );
    try {
      await Promise.race([
        checked.promise,
        Bun.sleep(1000).then(() => {
          throw new Error("Worker did not read its queue");
        }),
      ]);
      expect(providerCalls).toEqual(["POST", "GET"]);
      canRecover = true;
      const deadline = Date.now() + 1500;
      while ((await resumed.status(job, jobId)) !== "ready" && Date.now() < deadline) await Bun.sleep(10);
      expect(await resumed.status(job, jobId)).toBe("ready");
      const result = await resumed.run(job, "slot", "Prompt", AbortSignal.timeout(2000), authorize);
      expect(result.bytes.equals(video)).toBe(true);
      expect(result.invocationId).toBe("cgt-fixture");
      expect(providerCalls).toEqual(["POST", "GET", "GET"]);
      expect(diagnostics).toEqual([]);
      const restarted = new CreationMediaExecutors(root, {}, send);
      expect((await restarted.list("owner-a")).executors[0]).toMatchObject({ revision: 1, status: "connected" });
      expect((await restarted.list("owner-b")).executors).toEqual([]);
      await restarted.save("owner-a", { id, preset: "seedance-video", apiKey: "rotated-fixture-key", revision: 1 });
      expect((await restarted.list("owner-a")).executors[0]).toMatchObject({ revision: 2, status: "unverified" });
      await expect(restarted.assertBound("owner-a", binding)).rejects.toMatchObject({ code: "conflict" });
      expect(await resumed.status(job, jobId)).toBe("ready");
      await restarted.remove("owner-a", id, 2);
      const recovered = await new CreationMediaJobs(ledger, restarted, 1).run(
        job,
        "slot",
        "Prompt",
        AbortSignal.timeout(2000),
        authorize,
      );
      expect(recovered.bytes.equals(video)).toBe(true);
      expect(recovered.invocationId).toBe("cgt-fixture");
      expect(providerCalls).toEqual(["POST", "GET", "GET"]);
    } finally {
      await resumed.close();
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test.each(["rotated", "revoked", "endpoint removed"])(
  "a known provider job stops locally when its connection is %s",
  async (change) => {
    const root = await mkdtemp(join(tmpdir(), "panda-media-job-disconnected-"));
    const originalWait = new AbortController(),
      providerCalls: string[] = [],
      diagnostics: unknown[] = [];
    const send = (async (input, init) => {
      if (String(input).includes("?page_size=1")) return Response.json({ items: [] });
      providerCalls.push(String(init?.method));
      if (init?.method === "POST") return Response.json({ id: "cgt-fixture" });
      originalWait.abort();
      return Response.json({ id: "cgt-fixture", status: "running" });
    }) as typeof fetch;
    const owner = "owner-a",
      id = randomUUID(),
      state = join(root, "private"),
      ledger = join(root, "jobs"),
      endpoint = "https://ark-qa.example.test/api/v3",
      env = { PANDA_FORCE_MEDIA_EXECUTOR_ENDPOINTS: JSON.stringify({ "seedance-video": [endpoint] }) },
      service = new CreationMediaExecutors(state, env, send),
      socket = join(root, "worker.sock"),
      token = "a".repeat(64),
      client = mediaBrokerClient(socket, async () => token),
      authorize = async () => {};
    let broker = await serveMediaBroker(socket, token, service);
    try {
      const input = { id, preset: "seedance-video", apiKey: "fixture-key", baseUrl: endpoint, revision: 0 };
      await client.save(owner, input);
      const binding = await client.bind(owner, { kind: "video", source: "executor", executorId: id });
      const scope = { owner, binding, projectId: "project-a", creationId: randomUUID(), inputDigest: "a".repeat(64) };
      const initial = new CreationMediaJobs(ledger, client, 1);
      let jobId = "";
      await expect(
        initial.run(scope, "slot", "A drawing", originalWait.signal, authorize, (job) => {
          jobId = job;
        }),
      ).rejects.toBeDefined();
      expect(await initial.status(scope, jobId)).toBe("generating");
      expect(providerCalls).toEqual(["POST", "GET"]);

      if (change === "revoked") await client.remove(owner, id, 1);
      if (change === "rotated") await client.save(owner, { ...input, revision: 1, apiKey: "rotated-fixture-key" });
      await broker.close();
      const restarted = new CreationMediaExecutors(state, change === "endpoint removed" ? {} : env, send);
      broker = await serveMediaBroker(socket, token, restarted);
      const recovered = new CreationMediaJobs(ledger, client, 1);
      recovered.start(
        () => true,
        (error) => diagnostics.push(error),
      );
      try {
        const deadline = Date.now() + 2000;
        while ((await recovered.status(scope, jobId)) !== "stoppedLocally" && Date.now() < deadline)
          await Bun.sleep(10);
        expect(await recovered.status(scope, jobId)).toBe("stoppedLocally");
        await expect(
          recovered.run(scope, "slot", "A drawing", AbortSignal.timeout(1000), authorize),
        ).rejects.toMatchObject({ code: "stoppedLocally" });
        expect(providerCalls).toEqual(["POST", "GET"]);
        expect(diagnostics).toEqual([]);
      } finally {
        await recovered.close();
      }
      const journal = join(ledger, "jobs");
      const receipts = await Promise.all(
        (await readdir(journal)).map(
          async (name) => JSON.parse(await readFile(join(journal, name), "utf8")) as unknown,
        ),
      );
      expect(receipts).toContainEqual(expect.objectContaining({ stage: "pending", taskId: "cgt-fixture" }));
      expect(await readdir(join(ledger, "pending"))).toEqual([]);
    } finally {
      await broker.close();
      await rm(root, { recursive: true, force: true });
    }
  },
);

test("an executor reports a safe error without sharing a provider failure body or following redirects", async () => {
  const root = await mkdtemp(join(tmpdir(), "panda-creation-media-rejected-"));
  try {
    const send = (async (_url, init) => {
      expect(init?.redirect).toBe("error");
      return new Response("response echoing fixture-secret and https://fixture.internal", { status: 403 });
    }) as typeof fetch;
    const service = new CreationMediaExecutors(root, {}, send);
    await expect(
      service.save("owner-a", { id: randomUUID(), preset: "openai-image", apiKey: "fixture-secret", revision: 0 }),
    ).rejects.toMatchObject({ message: "authentication", code: "authentication" });
    expect((await service.list("owner-a")).executors).toEqual([]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test.each([
  ["uncertain", "awaitingConfirmation"],
  ["invalidResult", "failed"],
] as const)("job status after %s does not dispatch again", async (failure, state) => {
  const root = await mkdtemp(join(tmpdir(), "panda-media-job-status-"));
  try {
    const submitted = Promise.withResolvers<void>(),
      reply = Promise.withResolvers<void>();
    let calls = 0;
    const send = (async (_input, init) => {
      if (init?.method !== "POST") return Response.json({ id: "verified-model" });
      calls++;
      submitted.resolve();
      await reply.promise;
      if (failure === "uncertain") throw Error("Connection ended before the receipt");
      return Response.json({ data: [{ b64_json: Buffer.from("invalid image").toString("base64") }] });
    }) as typeof fetch;
    const media = new CreationMediaExecutors(join(root, "private"), {}, send);
    const id = randomUUID(),
      owner = "owner-a";
    await media.save(owner, { id, preset: "openai-image", apiKey: "fixture-key", revision: 0 });
    const binding = await media.bind(owner, { kind: "image", source: "executor", executorId: id });
    const scope = { owner, binding, projectId: "project-a", creationId: randomUUID(), inputDigest: "a".repeat(64) };
    const ledger = join(root, "jobs"),
      jobs = new CreationMediaJobs(ledger, media, 1),
      authorize = async () => {};
    let jobId: string | undefined;
    const work = jobs.run(scope, "slot", "A drawing", AbortSignal.timeout(2000), authorize, (id) => {
      jobId = id;
    });
    try {
      await submitted.promise;
      if (!jobId) throw Error("Missing media job ID");
      expect(await jobs.status(scope, jobId)).toBe("generating");
    } finally {
      reply.resolve();
    }
    await expect(work).rejects.toMatchObject({ code: failure });
    const restarted = new CreationMediaJobs(ledger, media, 1);
    expect(await restarted.status(scope, jobId)).toBe(state);
    await expect(restarted.run(scope, "slot", "A drawing", AbortSignal.timeout(1000), authorize)).rejects.toBeDefined();
    expect(calls).toBe(1);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("the private worker requires the application token and returns media without exporting credentials", async () => {
  const root = await mkdtemp(join(tmpdir(), "panda-media-broker-"));
  try {
    const token = "a".repeat(64),
      tokenPath = join(root, "application-token"),
      socket = join(root, "worker.sock"),
      bytes = Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAIAAAAECAIAAAArjXluAAAAEElEQVR4nGP4z8AARAzYKAB3pAf53le34gAAAABJRU5ErkJggg==",
        "base64",
      );
    await writeFile(tokenPath, token, { mode: 0o640 });
    let providerCalls = 0;
    const send = (async (_input, init) => {
      providerCalls++;
      expect(new Headers(init?.headers).get("authorization")).toBe("Bearer vendor-secret");
      return init?.method === "POST"
        ? Response.json(
            { data: [{ b64_json: bytes.toString("base64") }] },
            { headers: { "x-request-id": "owned-result" } },
          )
        : Response.json({ id: "verified-model" });
    }) as typeof fetch;
    const broker = await serveMediaBroker(socket, token, new CreationMediaExecutors(join(root, "private"), {}, send));
    try {
      const client = mediaBrokerClient(socket, () => readMediaBrokerToken(tokenPath)),
        outsider = mediaBrokerClient(socket, async () => "b".repeat(64));
      const executorId = randomUUID();
      const credentials = { id: executorId, preset: "openai-image", apiKey: "vendor-secret", revision: 0 };
      await expect(outsider.save("owner-a", credentials)).rejects.toMatchObject({ code: "authentication" });
      expect(providerCalls).toBe(0);
      expect(JSON.stringify(await client.save("owner-a", credentials))).not.toContain("vendor-secret");
      expect(JSON.stringify(await client.list("owner-a"))).not.toContain("vendor-secret");
      const selection = { kind: "image", source: "executor", executorId } as const;
      await expect(client.bind("owner-b", selection)).rejects.toMatchObject({ code: "notFound" });
      const binding = await client.bind("owner-a", selection);
      await expect(
        client.submit("owner-a", binding, "c".repeat(64), "An image", AbortSignal.timeout(5000)),
      ).resolves.toEqual({ state: "succeeded", bytes, invocationId: "owned-result" });
      expect(providerCalls).toBe(2);
      await chmod(tokenPath, 0o644);
      await expect(client.list("owner-a")).rejects.toMatchObject({ code: "unavailable" });
    } finally {
      await broker.close();
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("an installed reference CLI registers, verifies its account and delivers media through submit, status, result and download", async () => {
  const root = await mkdtemp(join(tmpdir(), "panda-creation-media-cli-check-"));
  try {
    const installed = join(root, "bin", "fixture"),
      manifest = join(root, "executor.json");
    await mkdir(join(root, "bin"));
    await copyFile(new URL("../support/creation-media-cli-fixture.ts", import.meta.url), installed);
    await chmod(installed, 0o755);
    const sha256 = createHash("sha256")
      .update(await readFile(installed))
      .digest("hex");
    const configuration = {
      schema: "panda.media-cli/v1",
      id: "fixture",
      revision: 1,
      version: "1.0.0",
      name: "Reference CLI",
      model: "fixture",
      mode: "async",
      capabilities: ["image.generate"],
      connection: { baseUrl: { mode: "provided", default: "https://provider.invalid" }, auth: "api-key" },
      entrypoint: "bin/fixture",
      usage: "USAGE.md",
      install: {
        mode: "preinstalled",
        guide: "INSTALL.md",
        artifacts: [
          {
            os: process.platform,
            arch: process.arch === "x64" ? "amd64" : process.arch,
            file: "bin/fixture",
            sha256,
          },
        ],
      },
      operations: Object.fromEntries(
        ["version", "check", "submit", "status", "result", "download", "cancel"].map((name) => [name, [name]]),
      ),
    };
    const environment = { PANDA_FORCE_MEDIA_CLI_MANIFESTS: JSON.stringify([manifest]) };
    await writeFile(manifest, JSON.stringify(configuration));
    expect(() => new CreationMediaExecutors(root, environment)).toThrow("invalidInput");
    await writeFile(join(root, "USAGE.md"), "Submit, query, get the result, and download.");
    await writeFile(join(root, "INSTALL.md"), "Install the reviewed executable and verify its SHA-256.");
    await writeFile(manifest, JSON.stringify({ ...configuration, version: "1.0.1" }));
    const incompatible = new CreationMediaExecutors(root, environment);
    expect((await incompatible.list("owner-a")).presets.map((preset) => preset.id)).not.toContain("cli-fixture");
    await expect(
      incompatible.save("owner-a", {
        id: randomUUID(),
        preset: "cli-fixture",
        apiKey: "fixture-secret",
        revision: 0,
      }),
    ).rejects.toMatchObject({ code: "unavailable" });
    await writeFile(manifest, JSON.stringify(configuration));
    const service = new CreationMediaExecutors(root, environment);
    expect((await service.list("owner-a")).presets.map((preset) => preset.id)).toContain("cli-fixture");
    const id = randomUUID();
    await expect(
      service.save("owner-a", { id, preset: "cli-fixture", apiKey: "invalid", revision: 0 }),
    ).rejects.toMatchObject({ code: "authentication" });
    const saved = await service.save("owner-a", { id, preset: "cli-fixture", apiKey: "fixture-secret", revision: 0 });
    expect(saved.status).toBe("connected");
    const binding = await service.bind("owner-a", { kind: "image", source: "executor", executorId: id });
    const result = await new CreationMediaJobs(join(root, "ledger"), service, 1).run(
      { owner: "owner-a", binding, creationId: randomUUID(), projectId: "project-a", inputDigest: "a".repeat(64) },
      "slot",
      "A drawing",
      AbortSignal.timeout(20000),
      async () => {},
    );
    expect(result.invocationId).toBe("fixture-task");
    expect(await decodedImage(result.bytes)).toMatchObject({ width: 2, height: 4, mime: "image/png" });
    const socket = join(root, "worker.sock"),
      token = "a".repeat(64),
      broker = await serveMediaBroker(socket, token, service);
    try {
      const client = mediaBrokerClient(socket, async () => token);
      await expect(
        client.cancel("owner-b", binding, "queued-fixture-task", AbortSignal.timeout(5000)),
      ).rejects.toMatchObject({
        code: "notFound",
      });
      for (const [taskId, state] of [
        ["queued-fixture-task", "cancelled"],
        ["fixture-task", "stoppedLocally"],
      ]) {
        await expect(client.cancel("owner-a", binding, taskId!, AbortSignal.timeout(5000))).resolves.toEqual({ state });
      }
      expect((await service.poll("owner-a", binding, "fixture-task", AbortSignal.timeout(5000))).state).toBe(
        "succeeded",
      );
    } finally {
      await broker.close();
    }
    const registrationState = join(root, "registration"),
      registrationEnv = {
        PANDA_FORCE_MEDIA_CLI_REGISTRATION_MANIFESTS: JSON.stringify([manifest]),
      };
    const registration = new CreationMediaExecutors(registrationState, registrationEnv);
    const gated = await serveMediaBroker(socket, token, registration);
    const apiPath = "/api/personal/creation-media-cli";
    let resolvedOwners = 0;
    const dispatch = createRouter(
      creationMediaExecutorRoutes(
        mediaBrokerClient(socket, async () => token),
        () => {
          resolvedOwners++;
          return "owner-a";
        },
      ),
    );
    const http = createServer((req, res) => {
      const role = req.headers["x-fixture-role"];
      if (role === "admin" || role === "member")
        recordLocalIdentity(req, { id: role, revision: 1, owner: role, username: role, role });
      void dispatch({ req, res, url: new URL(req.url!, "http://local") }).then((handled) => {
        if (!handled) res.writeHead(404).end();
      });
    });
    http.listen(0, "127.0.0.1");
    try {
      await once(http, "listening");
      const address = http.address();
      if (!address || typeof address === "string") throw Error("Missing test HTTP address");
      const api = (role: string, query = "", input?: object) =>
        fetch("http://127.0.0.1:" + address.port + apiPath + query, {
          headers: { "x-fixture-role": role, "content-type": "application/json" },
          ...(input ? { method: "POST", body: JSON.stringify(input) } : {}),
        });
      expect((await api("member")).status).toBe(403);
      expect((await api("unknown")).status).toBe(403);
      const { packages } = (await (await api("admin")).json()) as { packages: CreationMediaCliRegistration[] };
      const [item] = packages;
      expect(item).toMatchObject({ id: "cli-fixture", registered: false, sha256, version: "1.0.0" });
      const input = { id: item!.id, revision: item!.revision, fingerprint: item!.fingerprint };
      const query = "?id=cli-fixture&revision=1";
      expect((await api("member", query)).status).toBe(403);
      expect(await (await api("admin", query)).json()).toEqual({
        install: "Install the reviewed executable and verify its SHA-256.",
        usage: "Submit, query, get the result, and download.",
      });
      expect((await api("member", "", input)).status).toBe(403);
      expect((await api("member", "", { oversized: "x".repeat(2048) })).status).toBe(403);
      const oversized = await api("admin", "", { oversized: "x".repeat(2048) });
      expect(oversized.status).toBe(503);
      expect(await oversized.json()).toEqual({ code: "unavailable" });
      expect(resolvedOwners).toBe(0);
      const sendInvalid = (name: string, method: string, query = "") =>
        fetch("http://127.0.0.1:" + address.port + "/api/personal/creation-media-" + name + query, {
          method,
          headers: { "content-type": "application/json" },
          body: "{invalid",
        });
      for (const name of ["credentials", "executors"]) {
        const unexpectedQuery = await sendInvalid(name, "POST", "?unexpected=1");
        expect(unexpectedQuery.status).toBe(400);
        expect(await unexpectedQuery.json()).toEqual({ code: "invalidInput" });
      }
      expect(resolvedOwners).toBe(0);
      for (const name of ["credentials", "executors"]) {
        const malformed = await sendInvalid(name, "POST");
        expect(malformed.status).toBe(503);
        expect(await malformed.json()).toEqual({ code: "unavailable" });
      }
      expect(resolvedOwners).toBe(2);
      const methodMismatch = await sendInvalid("credentials", "PUT");
      expect(methodMismatch.status).toBe(405);
      expect(methodMismatch.headers.get("allow")).toBe("POST, DELETE");
      expect(resolvedOwners).toBe(2);
      expect((await api("admin", "", { ...input, path: manifest })).status).toBe(400);
      expect((await api("admin", "", { ...input, fingerprint: "0".repeat(64) })).status).toBe(409);
      const account = { id: randomUUID(), preset: input.id, apiKey: "fixture-secret", revision: 0 };
      await expect(registration.save("owner-a", account)).rejects.toMatchObject({ code: "notFound" });
      await chmod(installed, 0o644);
      expect((await api("admin", "", input)).status).toBe(503);
      expect((await registration.list("owner-a")).presets.map((entry) => entry.id)).not.toContain(input.id);
      await chmod(installed, 0o755);
      const replies = await Promise.all([api("admin", "", input), api("admin", "", input)]);
      expect(replies.map(({ status }) => status)).toEqual([200, 200]);
      const restarted = new CreationMediaExecutors(registrationState, registrationEnv);
      expect((await restarted.cliCatalog())[0]!.registered).toBe(true);
      expect(await restarted.save("owner-a", account)).toMatchObject({ status: "connected" });
      await writeFile(join(root, "USAGE.md"), "Changed documentation for the same revision.");
      const changed = new CreationMediaExecutors(registrationState, registrationEnv);
      const [replacement] = await changed.cliCatalog();
      expect(replacement).toMatchObject({ id: input.id, registered: false });
      await expect(
        changed.registerCli(input.id, input.revision, replacement!.fingerprint, AbortSignal.timeout(5000)),
      ).rejects.toMatchObject({ code: "conflict" });
    } finally {
      await new Promise<void>((resolve) => {
        http.close(() => resolve());
        http.closeAllConnections();
      });
      await gated.close();
    }
    await writeFile(installed, "tampered");
    expect(() => new CreationMediaExecutors(root, environment)).toThrow("unavailable");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}, 20000);

test("system plugin catalog retains historical revisions while listing the active revision by default", () => {
  const base: Omit<SystemPluginDefinition, "revision"> = {
    schemaVersion: 1,
    category: "executor",
    typeId: "demo-video",
    adapterId: "media-api",
    order: 1,
    data: { id: "demo-video" },
  };
  const catalog = new SystemPluginCatalog([
    { ...base, revision: 1, data: { id: "demo-video", version: 1 } },
    { ...base, revision: 2, data: { id: "demo-video", version: 2 } },
  ]);
  expect(catalog.list("executor").map(({ revision }) => revision)).toEqual([2]);
  expect(catalog.revisions("executor").map(({ revision }) => revision)).toEqual([2, 1]);
  expect(catalog.require("executor", "demo-video").revision).toBe(2);
  expect(catalog.require("executor", "demo-video", 1).revision).toBe(1);
  expect(
    catalog.bind("executor", new Map([["media-api", (def) => def.revision]]), undefined, { includeRetained: true }),
  ).toEqual([2, 1]);
  expect(
    () =>
      new SystemPluginCatalog([
        { ...base, revision: 1 },
        { ...base, revision: 1 },
      ]),
  ).toThrow("Duplicate system plugin type");
});

test("pending v1 executor jobs recover across retained v2 upgrades, survive unretained v2 rollback, preserve v1 model projections and block revocation races", async () => {
  const root = await mkdtemp(join(tmpdir(), "panda-executor-version-recovery-"));
  const v1Base = apiMediaPresets.find(({ id }) => id === "seedance-video")!;
  const v1Preset: ApiMediaPreset = {
    ...v1Base,
    version: 1,
    baseUrl: "https://v1.volces.example/api/v3",
    models: [
      { id: "seedance-v1-alpha", name: "Seedance v1 Alpha" },
      { id: "seedance-v1-beta", name: "Seedance v1 Beta" },
    ],
  };
  const v2Preset: ApiMediaPreset = {
    ...v1Base,
    version: 2,
    baseUrl: "https://v2.volces.example/api/v3",
    models: [
      { id: "seedance-v2-gamma", name: "Seedance v2 Gamma" },
      { id: "seedance-v2-delta", name: "Seedance v2 Delta" },
    ],
  };
  const validMp4 = await readFile(new URL("../support/media/preview.mp4", import.meta.url));
  try {
    let submits = 0;
    let polls = 0;
    const requestedHosts: string[] = [];
    let remoteStatus: "running" | "succeeded" = "running";
    const pollArrived = Promise.withResolvers<void>();
    const send = (async (input, init) => {
      const url = new URL(String(input));
      const method = (init?.method ?? "GET").toUpperCase();
      requestedHosts.push(`${method} ${url.host}${url.pathname}`);
      if (url.pathname.endsWith("/contents/generations/tasks") && method === "POST") {
        submits++;
        return Response.json({ id: `task-${submits}` });
      }
      if (url.pathname.includes("/contents/generations/tasks/") && method === "GET") {
        polls++;
        pollArrived.resolve();
        const taskId = url.pathname.split("/").at(-1)!;
        if (remoteStatus === "running") return Response.json({ id: taskId, status: "running" });
        return Response.json({
          id: taskId,
          status: "succeeded",
          content: { video_url: `https://${v1Preset.downloadHosts[0]}/video.mp4` },
        });
      }
      if (url.pathname.endsWith("/video.mp4"))
        return new Response(validMp4, { headers: { "content-type": "video/mp4" } });
      return Response.json({ items: [] });
    }) as typeof fetch;

    // 1. Submit a pending job under v1 using a shared credential and assert v1 endpoint + v1 models.
    const v1Service = new CreationMediaExecutors(root, {}, send, [v1Preset]);
    const credId = randomUUID();
    const execId = randomUUID();
    await v1Service.saveCredential("owner-a", {
      id: credId,
      target: "volcengine",
      name: "Shared Volcengine",
      apiKey: "secret-v1-key",
      revision: 0,
    });
    const savedV1 = await v1Service.save("owner-a", {
      id: execId,
      preset: "seedance-video",
      credentialId: credId,
      revision: 0,
    });
    expect(savedV1.presetVersion).toBe(1);
    const bindingV1 = await v1Service.bind("owner-a", {
      kind: "video",
      source: "executor",
      executorId: execId,
      model: "seedance-v1-beta",
    });
    const scope = {
      owner: "owner-a",
      creationId: randomUUID(),
      projectId: "project-a",
      inputDigest: "b".repeat(64),
      binding: bindingV1,
    };
    const jobsRoot = join(root, "jobs");
    const v1Jobs = new CreationMediaJobs(jobsRoot, v1Service, 10);
    const submitAbort = new AbortController();
    let jobId = "";
    const firstRun = v1Jobs
      .run(
        scope,
        "call-1",
        "Render a coastal clip",
        submitAbort.signal,
        async () => {},
        (id) => {
          jobId = id;
        },
      )
      .catch((error) => {
        if (!submitAbort.signal.aborted) pollArrived.reject(error);
      });
    await pollArrived.promise;
    submitAbort.abort(new Error("simulate restart during upgrade"));
    await firstRun;
    expect(submits).toBe(1);
    expect(requestedHosts.some((entry) => entry.startsWith("POST v1.volces.example"))).toBe(true);
    expect(await v1Jobs.status(scope, jobId)).toBe("generating");

    // 2. Unretained v2 upgrade (v1 removed): catalog flags versionUnavailable matching bind(),
    //    retainedPresets omits unavailable v1, pending job is NOT turned into stoppedLocally and NEVER resubmits.
    const unretainedV2 = new CreationMediaExecutors(root, {}, send, [v2Preset]);
    const listOnUnretained = await unretainedV2.list("owner-a");
    expect(listOnUnretained.presets.map(({ id, version }) => [id, version])).toEqual([["seedance-video", 2]]);
    expect(listOnUnretained.retainedPresets).toBeUndefined();
    expect(listOnUnretained.executors[0]).toMatchObject({
      id: execId,
      presetVersion: 1,
      versionUnavailable: true,
      status: "unverified",
    });
    await expect(
      unretainedV2.bind("owner-a", { kind: "video", source: "executor", executorId: execId }),
    ).rejects.toMatchObject({
      code: "versionUnavailable",
    });
    const unretainedJobs = new CreationMediaJobs(jobsRoot, unretainedV2, 10);
    await expect(
      unretainedJobs.run(scope, "call-1", "Render a coastal clip", AbortSignal.timeout(5000), async () => {}),
    ).rejects.toMatchObject({ code: "versionUnavailable" });
    expect(await unretainedJobs.status(scope, jobId)).toBe("versionUnavailable");
    expect(submits).toBe(1);

    // 3. A2-05: Retained v2 exposes v2 as default preset AND preserves v1 model catalog in retainedPresets for bound v1 instances.
    const retainedV2 = new CreationMediaExecutors(root, {}, send, [v2Preset, v1Preset]);
    const listOnRetained = await retainedV2.list("owner-a");
    expect(listOnRetained.presets.map(({ id, version }) => [id, version])).toEqual([["seedance-video", 2]]);
    expect(listOnRetained.presets[0]!.models.map(({ id }) => id)).toEqual(["seedance-v2-gamma", "seedance-v2-delta"]);
    expect(listOnRetained.retainedPresets?.map(({ id, version }) => [id, version])).toEqual([["seedance-video", 1]]);
    const boundProjection = boundExecutorPreset(listOnRetained, listOnRetained.executors[0]!);
    expect(boundProjection?.models.map(({ id }) => id)).toEqual(["seedance-v1-alpha", "seedance-v1-beta"]);
    expect(
      await retainedV2.bind("owner-a", {
        kind: "video",
        source: "executor",
        executorId: execId,
        model: "seedance-v1-alpha",
      }),
    ).toMatchObject({ presetVersion: 1, model: "seedance-v1-alpha" });
    await expect(
      retainedV2.bind("owner-a", {
        kind: "video",
        source: "executor",
        executorId: execId,
        model: "seedance-v2-gamma",
      }),
    ).rejects.toMatchObject({ code: "invalidInput" });

    // 4. Upgrading the executor config from v1 -> v2 keeping the same credential uses v2 endpoint and still recovers the pending v1 job on v1 endpoint.
    remoteStatus = "succeeded";
    const upgraded = await retainedV2.save("owner-a", {
      id: execId,
      preset: "seedance-video",
      credentialId: credId,
      revision: 1,
    });
    expect(upgraded).toMatchObject({ presetVersion: 2, revision: 2 });
    expect(requestedHosts.some((entry) => entry.startsWith("GET v2.volces.example"))).toBe(true);
    const pollsBeforeRecover = polls;
    const retainedJobs = new CreationMediaJobs(jobsRoot, retainedV2, 10);
    const recovered = await retainedJobs.run(
      scope,
      "call-1",
      "Render a coastal clip",
      AbortSignal.timeout(5000),
      async () => {},
    );
    expect(recovered.bytes.equals(validMp4)).toBe(true);
    expect(await retainedJobs.status(scope, jobId)).toBe("ready");
    expect(submits).toBe(1);
    expect(polls).toBe(pollsBeforeRecover + 1);
    expect(
      requestedHosts.some((entry) =>
        entry.startsWith("GET v1.volces.example/api/v3/contents/generations/tasks/task-1"),
      ),
    ).toBe(true);

    // 5. A2-01 deterministic latch race: pause after reading old shared credential, then rotate or delete before provider dispatch -> 0 provider calls.
    for (const action of ["rotate", "delete"] as const) {
      const raceCredId = randomUUID();
      const raceExecId = randomUUID();
      await retainedV2.saveCredential("owner-a", {
        id: raceCredId,
        target: "volcengine",
        name: `Race ${action}`,
        apiKey: "race-key-1",
        revision: 0,
      });
      await v1Service.save("owner-a", {
        id: raceExecId,
        preset: "seedance-video",
        credentialId: raceCredId,
        revision: 0,
      });
      const raceBinding = await v1Service.bind("owner-a", {
        kind: "video",
        source: "executor",
        executorId: raceExecId,
      });
      const entered = Promise.withResolvers<void>();
      const release = Promise.withResolvers<void>();
      const originalAvailable = MediaCliRegistry.prototype.available;
      MediaCliRegistry.prototype.available = async function (id, version) {
        MediaCliRegistry.prototype.available = originalAvailable;
        entered.resolve();
        await release.promise;
        return originalAvailable.call(this, id, version);
      };
      const pollsBeforeRace = polls;
      try {
        const racingPoll = retainedV2.poll("owner-a", raceBinding, "task-race", AbortSignal.timeout(5000));
        await entered.promise;
        if (action === "rotate") {
          await retainedV2.saveCredential("owner-a", {
            id: raceCredId,
            target: "volcengine",
            name: `Race ${action}`,
            apiKey: "race-key-2",
            revision: 1,
          });
        } else {
          await retainedV2.removeCredential("owner-a", raceCredId, 1);
        }
        release.resolve();
        await expect(racingPoll).rejects.toMatchObject({ code: "stoppedLocally" });
        expect(polls).toBe(pollsBeforeRace);
      } finally {
        MediaCliRegistry.prototype.available = originalAvailable;
      }
    }

    // 6. A2-02 credential switching A -> B -> A (inline and shared) and rotate-back-to-same-string must NEVER resurrect old jobs.
    const inlineExecId = randomUUID();
    await v1Service.save("owner-a", { id: inlineExecId, preset: "seedance-video", apiKey: "inline-A", revision: 0 });
    const inlineBinding = await v1Service.bind("owner-a", {
      kind: "video",
      source: "executor",
      executorId: inlineExecId,
    });
    await v1Service.save("owner-a", { id: inlineExecId, preset: "seedance-video", apiKey: "inline-B", revision: 1 });
    await v1Service.save("owner-a", { id: inlineExecId, preset: "seedance-video", apiKey: "inline-A", revision: 2 });
    const pollsBeforeInline = polls;
    await expect(
      retainedV2.poll("owner-a", inlineBinding, "task-inline", AbortSignal.timeout(5000)),
    ).rejects.toMatchObject({ code: "stoppedLocally" });
    expect(polls).toBe(pollsBeforeInline);

    const sharedA = randomUUID();
    const sharedB = randomUUID();
    const switchExecId = randomUUID();
    await v1Service.saveCredential("owner-a", {
      id: sharedA,
      target: "volcengine",
      name: "Cred A",
      apiKey: "key-A",
      revision: 0,
    });
    await v1Service.saveCredential("owner-a", {
      id: sharedB,
      target: "volcengine",
      name: "Cred B",
      apiKey: "key-B",
      revision: 0,
    });
    await v1Service.save("owner-a", {
      id: switchExecId,
      preset: "seedance-video",
      credentialId: sharedA,
      revision: 0,
    });
    const switchBinding = await v1Service.bind("owner-a", {
      kind: "video",
      source: "executor",
      executorId: switchExecId,
    });
    await v1Service.save("owner-a", {
      id: switchExecId,
      preset: "seedance-video",
      credentialId: sharedB,
      revision: 1,
    });
    await v1Service.save("owner-a", {
      id: switchExecId,
      preset: "seedance-video",
      credentialId: sharedA,
      revision: 2,
    });
    const pollsBeforeSwitch = polls;
    await expect(
      retainedV2.poll("owner-a", switchBinding, "task-switch", AbortSignal.timeout(5000)),
    ).rejects.toMatchObject({ code: "stoppedLocally" });
    expect(polls).toBe(pollsBeforeSwitch);

    const rotExecId = randomUUID();
    await v1Service.save("owner-a", { id: rotExecId, preset: "seedance-video", credentialId: sharedA, revision: 0 });
    const rotBinding = await v1Service.bind("owner-a", { kind: "video", source: "executor", executorId: rotExecId });
    await v1Service.saveCredential("owner-a", {
      id: sharedA,
      target: "volcengine",
      name: "Cred A",
      apiKey: "key-temp",
      revision: 1,
    });
    await v1Service.saveCredential("owner-a", {
      id: sharedA,
      target: "volcengine",
      name: "Cred A",
      apiKey: "key-A",
      revision: 2,
    });
    const pollsBeforeRotBack = polls;
    await expect(retainedV2.poll("owner-a", rotBinding, "task-rot", AbortSignal.timeout(5000))).rejects.toMatchObject({
      code: "stoppedLocally",
    });
    expect(polls).toBe(pollsBeforeRotBack);

    const delExecId = randomUUID();
    await v1Service.save("owner-a", { id: delExecId, preset: "seedance-video", credentialId: sharedB, revision: 0 });
    const delBinding = await v1Service.bind("owner-a", { kind: "video", source: "executor", executorId: delExecId });
    await v1Service.remove("owner-a", delExecId, 1);
    const pollsBeforeDel = polls;
    await expect(retainedV2.poll("owner-a", delBinding, "task-del", AbortSignal.timeout(5000))).rejects.toMatchObject({
      code: "stoppedLocally",
    });
    expect(polls).toBe(pollsBeforeDel);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}, 20000);

test("A2-03 bounded backoff recovers in-flight jobs without main-app restart and A2-04 separates unsent vs acknowledged vs uncertain dispatch", async () => {
  const root = await mkdtemp(join(tmpdir(), "panda-executor-backoff-dispatch-"));
  const v1Base = apiMediaPresets.find(({ id }) => id === "seedance-video")!;
  const v1Preset: ApiMediaPreset = { ...v1Base, version: 1, baseUrl: "https://v1.volces.example/api/v3" };
  const v2Preset: ApiMediaPreset = { ...v1Base, version: 2, baseUrl: "https://v2.volces.example/api/v3" };
  const validMp4 = await readFile(new URL("../support/media/preview.mp4", import.meta.url));
  try {
    let submits = 0;
    let polls = 0;
    let remoteStatus: "running" | "succeeded" = "running";
    let dropSubmitResponse = false;
    let firstPoll = Promise.withResolvers<void>();
    const send = (async (input, init) => {
      const url = new URL(String(input));
      const method = (init?.method ?? "GET").toUpperCase();
      if (url.pathname.endsWith("/contents/generations/tasks") && method === "POST") {
        submits++;
        if (dropSubmitResponse) return new Response("upstream timeout", { status: 503 });
        return Response.json({ id: `task-${submits}` });
      }
      if (url.pathname.includes("/contents/generations/tasks/") && method === "GET") {
        polls++;
        firstPoll.resolve();
        const taskId = url.pathname.split("/").at(-1)!;
        if (remoteStatus === "running") return Response.json({ id: taskId, status: "running" });
        return Response.json({
          id: taskId,
          status: "succeeded",
          content: { video_url: `https://${v1Preset.downloadHosts[0]}/video.mp4` },
        });
      }
      if (url.pathname.endsWith("/video.mp4"))
        return new Response(validMp4, { headers: { "content-type": "video/mp4" } });
      return Response.json({ items: [] });
    }) as typeof fetch;

    const v1Service = new CreationMediaExecutors(root, {}, send, [v1Preset]);
    const unretainedV2 = new CreationMediaExecutors(root, {}, send, [v2Preset]);
    const retainedV2 = new CreationMediaExecutors(root, {}, send, [v2Preset, v1Preset]);

    const credId = randomUUID();
    const execId = randomUUID();
    await v1Service.saveCredential("owner-a", {
      id: credId,
      target: "volcengine",
      name: "Shared",
      apiKey: "secret-key",
      revision: 0,
    });
    await v1Service.save("owner-a", { id: execId, preset: "seedance-video", credentialId: credId, revision: 0 });
    const binding = await v1Service.bind("owner-a", { kind: "video", source: "executor", executorId: execId });

    let activeWorker: CreationMediaExecutors = v1Service;
    let pollAttempts = 0;
    let simulateSubmitVersionRace = false;
    const swappablePort = {
      assertBound: (owner: string, b: typeof binding) => activeWorker.assertBound(owner, b),
      submit: (owner: string, b: typeof binding, id: string, prompt: string, signal: AbortSignal) => {
        if (simulateSubmitVersionRace) {
          simulateSubmitVersionRace = false;
          return unretainedV2.submit(owner, b, id, prompt, signal);
        }
        return activeWorker.submit(owner, b, id, prompt, signal);
      },
      poll: (owner: string, b: typeof binding, taskId: string, signal: AbortSignal) => {
        pollAttempts++;
        return activeWorker.poll(owner, b, taskId, signal);
      },
      cancel: (owner: string, b: typeof binding, taskId: string, signal: AbortSignal) =>
        activeWorker.cancel(owner, b, taskId, signal),
    };

    let clock = 10_000;
    const jobsRoot = join(root, "jobs");
    const jobs = new CreationMediaJobs(jobsRoot, swappablePort, 15, () => clock, 2000);

    // A2-04 Class 1: queued + unsent (including post-dispatch-write race) stays queued and submits once after recovery.
    const unsentScope = {
      owner: "owner-a",
      creationId: randomUUID(),
      projectId: "project-a",
      inputDigest: "1".repeat(64),
      binding,
    };
    let unsentJobId = "";
    simulateSubmitVersionRace = true;
    await expect(
      jobs.run(
        unsentScope,
        "unsent-call",
        "Unsent clip",
        AbortSignal.timeout(5000),
        async () => {},
        (id) => {
          unsentJobId = id;
        },
      ),
    ).rejects.toMatchObject({ code: "versionUnavailable" });
    expect(submits).toBe(0);
    expect(await jobs.status(unsentScope, unsentJobId)).toBe("queued");

    activeWorker = unretainedV2;
    await expect(
      jobs.run(unsentScope, "unsent-call", "Unsent clip", AbortSignal.timeout(5000), async () => {}),
    ).rejects.toMatchObject({ code: "versionUnavailable" });
    expect(submits).toBe(0);
    expect(await jobs.status(unsentScope, unsentJobId)).toBe("queued");

    activeWorker = retainedV2;
    remoteStatus = "succeeded";
    const unsentResult = await jobs.run(
      unsentScope,
      "unsent-call",
      "Unsent clip",
      AbortSignal.timeout(5000),
      async () => {},
    );
    expect(unsentResult.bytes.equals(validMp4)).toBe(true);
    expect(submits).toBe(1);
    expect(await jobs.status(unsentScope, unsentJobId)).toBe("ready");

    // A2-03 + A2-04 Class 2: acknowledged taskId recovers in the SAME CreationMediaJobs instance via bounded backoff.
    remoteStatus = "running";
    firstPoll = Promise.withResolvers<void>();
    const ackScope = {
      owner: "owner-a",
      creationId: randomUUID(),
      projectId: "project-a",
      inputDigest: "2".repeat(64),
      binding,
    };
    let ackJobId = "";
    const ackAbort = new AbortController();
    const ackRun = jobs
      .run(
        ackScope,
        "ack-call",
        "Acknowledged clip",
        ackAbort.signal,
        async () => {},
        (id) => {
          ackJobId = id;
        },
      )
      .catch((error) => {
        if (!ackAbort.signal.aborted) firstPoll.reject(error);
      });
    await firstPoll.promise;
    ackAbort.abort(new Error("caller disconnected"));
    await ackRun;
    expect(submits).toBe(2);

    activeWorker = unretainedV2;
    const diagnostics: unknown[] = [];
    const attemptsBeforeStart = pollAttempts;
    jobs.start(
      () => true,
      (error) => diagnostics.push(error),
    );
    try {
      for (let i = 0; i < 60 && (await jobs.status(ackScope, ackJobId)) !== "versionUnavailable"; i++) {
        await Bun.sleep(15);
      }
      expect(await jobs.status(ackScope, ackJobId)).toBe("versionUnavailable");
      const attemptsAtBlock = pollAttempts;
      expect(attemptsAtBlock).toBe(attemptsBeforeStart + 1);
      await Bun.sleep(80);
      expect(pollAttempts).toBe(attemptsAtBlock);
      expect(diagnostics).toHaveLength(1);

      activeWorker = retainedV2;
      remoteStatus = "succeeded";
      clock += 5000;
      for (let i = 0; i < 80 && (await jobs.status(ackScope, ackJobId)) !== "ready"; i++) {
        await Bun.sleep(15);
      }
      expect(await jobs.status(ackScope, ackJobId)).toBe("ready");
      expect(submits).toBe(2);
    } finally {
      await jobs.close();
    }

    // A2-03 revocation during versionUnavailable backoff stops cleanly on next bounded re-check.
    remoteStatus = "running";
    firstPoll = Promise.withResolvers<void>();
    const revScope = {
      owner: "owner-a",
      creationId: randomUUID(),
      projectId: "project-a",
      inputDigest: "3".repeat(64),
      binding,
    };
    let revJobId = "";
    const revAbort = new AbortController();
    const revRun = jobs
      .run(
        revScope,
        "rev-call",
        "Revoked while waiting",
        revAbort.signal,
        async () => {},
        (id) => {
          revJobId = id;
        },
      )
      .catch((error) => {
        if (!revAbort.signal.aborted) firstPoll.reject(error);
      });
    await firstPoll.promise;
    revAbort.abort(new Error("caller disconnected"));
    await revRun;
    expect(submits).toBe(3);

    activeWorker = unretainedV2;
    jobs.start(
      () => true,
      () => {},
    );
    try {
      for (let i = 0; i < 60 && (await jobs.status(revScope, revJobId)) !== "versionUnavailable"; i++) {
        await Bun.sleep(15);
      }
      expect(await jobs.status(revScope, revJobId)).toBe("versionUnavailable");
      const pollsBeforeRevokeCheck = polls;
      await unretainedV2.saveCredential("owner-a", {
        id: credId,
        target: "volcengine",
        name: "Shared",
        apiKey: "revoked-new-key",
        revision: 1,
      });
      clock += 5000;
      for (let i = 0; i < 80 && (await jobs.status(revScope, revJobId)) !== "stoppedLocally"; i++) {
        await Bun.sleep(15);
      }
      expect(await jobs.status(revScope, revJobId)).toBe("stoppedLocally");
      expect(polls).toBe(pollsBeforeRevokeCheck);
    } finally {
      await jobs.close();
    }

    // A2-04 Class 3: submission sent & response lost stays awaitingConfirmation / uncertain and NEVER resubmits.
    activeWorker = v1Service;
    const freshBinding = await v1Service.bind("owner-a", { kind: "video", source: "executor", executorId: execId });
    const uncertainScope = {
      owner: "owner-a",
      creationId: randomUUID(),
      projectId: "project-a",
      inputDigest: "4".repeat(64),
      binding: freshBinding,
    };
    let uncertainJobId = "";
    dropSubmitResponse = true;
    await expect(
      jobs.run(
        uncertainScope,
        "uncertain-call",
        "Lost response clip",
        AbortSignal.timeout(5000),
        async () => {},
        (id) => {
          uncertainJobId = id;
        },
      ),
    ).rejects.toMatchObject({ code: "uncertain" });
    expect(submits).toBe(4);
    expect(await jobs.status(uncertainScope, uncertainJobId)).toBe("awaitingConfirmation");
    dropSubmitResponse = false;
    await expect(
      jobs.run(uncertainScope, "uncertain-call", "Lost response clip", AbortSignal.timeout(5000), async () => {}),
    ).rejects.toMatchObject({ code: "uncertain" });
    expect(submits).toBe(4);
    expect(await jobs.status(uncertainScope, uncertainJobId)).toBe("awaitingConfirmation");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}, 20000);

test("R2-01 rotated shared credential serves new jobs through MediaBroker without editing executor, and R2-02/R2-03 handle empty preset catalogs", async () => {
  const root = await mkdtemp(join(tmpdir(), "panda-executor-r2-"));
  const v1Base = apiMediaPresets.find(({ id }) => id === "seedance-video")!;
  const v1Preset: ApiMediaPreset = { ...v1Base, version: 1, baseUrl: "https://v1.volces.example/api/v3" };
  const validMp4 = await readFile(new URL("../support/media/preview.mp4", import.meta.url));
  try {
    let submits = 0;
    let polls = 0;
    let remoteStatus: "running" | "succeeded" = "running";
    const seenAuthHeaders: string[] = [];
    let pollArrived = Promise.withResolvers<void>();
    const send = (async (input, init) => {
      const url = new URL(String(input));
      const method = (init?.method ?? "GET").toUpperCase();
      const auth = new Headers(init?.headers).get("authorization") ?? "";
      if (url.pathname.endsWith("/contents/generations/tasks") && method === "POST") {
        submits++;
        seenAuthHeaders.push(auth);
        return Response.json({ id: `r2-task-${submits}` });
      }
      if (url.pathname.includes("/contents/generations/tasks/") && method === "GET") {
        polls++;
        seenAuthHeaders.push(auth);
        pollArrived.resolve();
        const taskId = url.pathname.split("/").at(-1)!;
        if (remoteStatus === "running") return Response.json({ id: taskId, status: "running" });
        return Response.json({
          id: taskId,
          status: "succeeded",
          content: { video_url: `https://${v1Preset.downloadHosts[0]}/video.mp4` },
        });
      }
      if (url.pathname.endsWith("/video.mp4"))
        return new Response(validMp4, { headers: { "content-type": "video/mp4" } });
      return Response.json({ items: [] });
    }) as typeof fetch;

    const service = new CreationMediaExecutors(root, {}, send, [v1Preset]);
    const socket = join(root, "r2-broker.sock");
    const token = "b".repeat(64);
    const broker = await serveMediaBroker(socket, token, service);
    const client = mediaBrokerClient(socket, async () => token);
    try {
      // --- R2-01: Shared credential rotation through real MediaBroker ---
      const credId = randomUUID();
      const execId = randomUUID();
      await client.saveCredential("owner-a", {
        id: credId,
        target: "volcengine",
        name: "Shared Key",
        apiKey: "key-v1",
        revision: 0,
      });
      await client.save("owner-a", { id: execId, preset: "seedance-video", credentialId: credId, revision: 0 });
      const oldBinding = await client.bind("owner-a", { kind: "video", source: "executor", executorId: execId });
      expect(oldBinding.credentialRevision).toBe(1);

      // Rotate shared credential to key-v2 WITHOUT editing the executor.
      await client.saveCredential("owner-a", {
        id: credId,
        target: "volcengine",
        name: "Shared Key",
        apiKey: "key-v2",
        revision: 1,
      });

      // Old binding must be stopped locally with 0 outbound calls.
      const pollsBeforeOld = polls;
      await expect(client.poll("owner-a", oldBinding, "old-task", AbortSignal.timeout(5000))).rejects.toMatchObject({
        code: "stoppedLocally",
      });
      expect(polls).toBe(pollsBeforeOld);

      // New job bound after rotation (without editing executor) submits with key-v2 and polls cleanly!
      const newBinding = await client.bind("owner-a", { kind: "video", source: "executor", executorId: execId });
      expect(newBinding.credentialRevision).toBe(2);
      const jobs = new CreationMediaJobs(join(root, "broker-jobs"), client, 10);
      const scope = {
        owner: "owner-a",
        creationId: randomUUID(),
        projectId: "project-a",
        inputDigest: "d".repeat(64),
        binding: newBinding,
      };
      let jobId = "";
      const pause = new AbortController();
      const firstPass = jobs
        .run(
          scope,
          "r2-rotated-new",
          "Clip after rotation",
          pause.signal,
          async () => {},
          (id) => {
            jobId = id;
          },
        )
        .catch((error) => {
          if (!pause.signal.aborted) pollArrived.reject(error);
        });
      await pollArrived.promise;
      pause.abort(new Error("pause before harmless executor rename"));
      await firstPass;
      expect(submits).toBe(1);
      expect(polls).toBe(1);
      expect(seenAuthHeaders).toEqual(["Bearer key-v2", "Bearer key-v2"]);
      expect(await jobs.status(scope, jobId)).toBe("generating");

      // Re-saving executor name keeping the same credentialId must NOT kill the running new job.
      await client.save("owner-a", {
        id: execId,
        preset: "seedance-video",
        credentialId: credId,
        name: "Renamed Seedance",
        revision: 1,
      });
      remoteStatus = "succeeded";
      const completed = await jobs.run(
        scope,
        "r2-rotated-new",
        "Clip after rotation",
        AbortSignal.timeout(5000),
        async () => {},
      );
      expect(completed.bytes.equals(validMp4)).toBe(true);
      expect(await jobs.status(scope, jobId)).toBe("ready");
      expect(submits).toBe(1);

      // --- R2-02: All descriptors temporarily missing -> unsent queued job stays queued, not permanently failed ---
      const emptyWorker = new CreationMediaExecutors(root, {}, send, []);
      const currentBinding = await service.bind("owner-a", { kind: "video", source: "executor", executorId: execId });
      let useEmptyOnSubmit = true;
      let currentWorker: CreationMediaExecutors = service;
      const switchingPort = {
        assertBound: (owner: string, b: typeof currentBinding) => currentWorker.assertBound(owner, b),
        submit: (owner: string, b: typeof currentBinding, id: string, prompt: string, signal: AbortSignal) => {
          if (useEmptyOnSubmit) {
            useEmptyOnSubmit = false;
            return emptyWorker.submit(owner, b, id, prompt, signal);
          }
          return currentWorker.submit(owner, b, id, prompt, signal);
        },
        poll: (owner: string, b: typeof currentBinding, taskId: string, signal: AbortSignal) =>
          currentWorker.poll(owner, b, taskId, signal),
        cancel: (owner: string, b: typeof currentBinding, taskId: string, signal: AbortSignal) =>
          currentWorker.cancel(owner, b, taskId, signal),
      };
      const r2Jobs = new CreationMediaJobs(join(root, "r2-missing-jobs"), switchingPort, 10);
      const missingScope = {
        owner: "owner-a",
        creationId: randomUUID(),
        projectId: "project-a",
        inputDigest: "e".repeat(64),
        binding: currentBinding,
      };
      let missingJobId = "";
      const submitsBeforeMissing = submits;
      await expect(
        r2Jobs.run(
          missingScope,
          "r2-empty-catalog",
          "Empty catalog clip",
          AbortSignal.timeout(5000),
          async () => {},
          (id) => {
            missingJobId = id;
          },
        ),
      ).rejects.toMatchObject({ code: "versionUnavailable" });
      expect(submits).toBe(submitsBeforeMissing);
      expect(await r2Jobs.status(missingScope, missingJobId)).toBe("queued");

      // Retry while catalog is still completely empty -> still versionUnavailable + queued, 0 submits.
      currentWorker = emptyWorker;
      await expect(
        r2Jobs.run(missingScope, "r2-empty-catalog", "Empty catalog clip", AbortSignal.timeout(5000), async () => {}),
      ).rejects.toMatchObject({ code: "versionUnavailable" });
      expect(submits).toBe(submitsBeforeMissing);
      expect(await r2Jobs.status(missingScope, missingJobId)).toBe("queued");

      // Restore descriptor -> original job submits once and completes.
      currentWorker = service;
      const restored = await r2Jobs.run(
        missingScope,
        "r2-empty-catalog",
        "Empty catalog clip",
        AbortSignal.timeout(5000),
        async () => {},
      );
      expect(restored.bytes.equals(validMp4)).toBe(true);
      expect(submits).toBe(submitsBeforeMissing + 1);
      expect(await r2Jobs.status(missingScope, missingJobId)).toBe("ready");

      // --- R2-03: Empty catalog must still detect revoked/rotated/deleted/switched credentials as stoppedLocally ---
      // 1) Valid credential + empty catalog -> versionUnavailable
      await expect(
        emptyWorker.poll("owner-a", currentBinding, "pending-empty-task", AbortSignal.timeout(5000)),
      ).rejects.toMatchObject({ code: "versionUnavailable" });

      // 2) Rotate shared credential while catalog is empty -> stoppedLocally (NOT versionUnavailable), and stays stopped after restore.
      const pollsBeforeR203 = polls;
      await service.saveCredential("owner-a", {
        id: credId,
        target: "volcengine",
        name: "Shared Key",
        apiKey: "key-v3",
        revision: 2,
      });
      await expect(
        emptyWorker.poll("owner-a", currentBinding, "pending-empty-task", AbortSignal.timeout(5000)),
      ).rejects.toMatchObject({ code: "stoppedLocally" });
      await expect(
        service.poll("owner-a", currentBinding, "pending-empty-task", AbortSignal.timeout(5000)),
      ).rejects.toMatchObject({ code: "stoppedLocally" });
      expect(polls).toBe(pollsBeforeR203);

      // 3) Delete shared credential while catalog is empty -> stoppedLocally.
      const credToDelete = randomUUID();
      const execForDelete = randomUUID();
      await service.saveCredential("owner-a", {
        id: credToDelete,
        target: "volcengine",
        name: "Disposable",
        apiKey: "del-key",
        revision: 0,
      });
      await service.save("owner-a", {
        id: execForDelete,
        preset: "seedance-video",
        credentialId: credToDelete,
        revision: 0,
      });
      const delCredBinding = await service.bind("owner-a", {
        kind: "video",
        source: "executor",
        executorId: execForDelete,
      });
      await service.removeCredential("owner-a", credToDelete, 1);
      await expect(
        emptyWorker.poll("owner-a", delCredBinding, "pending-del-cred", AbortSignal.timeout(5000)),
      ).rejects.toMatchObject({ code: "stoppedLocally" });

      // 4) Explicitly deleting an executor before submit still forbids dispatch (notFound -> failed).
      const delExecScope = {
        owner: "owner-a",
        creationId: randomUUID(),
        projectId: "project-a",
        inputDigest: "f".repeat(64),
        binding: await service.bind("owner-a", { kind: "video", source: "executor", executorId: execId }),
      };
      await service.remove("owner-a", execId, 2);
      const submitsBeforeDel = submits;
      await expect(
        r2Jobs.run(delExecScope, "r2-deleted-exec", "Deleted exec clip", AbortSignal.timeout(5000), async () => {}),
      ).rejects.toMatchObject({ code: "notFound" });
      expect(submits).toBe(submitsBeforeDel);
    } finally {
      await broker.close();
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}, 20000);

test("R3-01 rollback legacy writes cannot reset authGeneration to resurrect old tasks, and missing v1 does not infer target from a newer provider", async () => {
  const root = await mkdtemp(join(tmpdir(), "panda-executor-r3-"));
  const v1Base = apiMediaPresets.find(({ id }) => id === "seedance-video")!;
  const v1Preset: ApiMediaPreset = { ...v1Base, version: 1, baseUrl: "https://v1.volces.example/api/v3" };
  const v2DifferentProvider: ApiMediaPreset = {
    ...v1Base,
    version: 2,
    provider: "fal",
    baseUrl: "https://v2.fal.example/api/v3",
  };
  try {
    let submits = 0;
    let polls = 0;
    const send = (async (input, init) => {
      const url = new URL(String(input));
      const method = (init?.method ?? "GET").toUpperCase();
      if (url.pathname.endsWith("/contents/generations/tasks") && method === "POST") {
        submits++;
        return Response.json({ id: `r3-task-${submits}` });
      }
      if (url.pathname.includes("/contents/generations/tasks/") && method === "GET") {
        polls++;
        const taskId = url.pathname.split("/").at(-1)!;
        return Response.json({ id: taskId, status: "running" });
      }
      return Response.json({ items: [] });
    }) as typeof fetch;

    const mediaRoot = join(root, "creation-media");
    const revisions = new MediaExecutorRevisions(mediaRoot);
    const credentials = mediaExecutorCredentials(mediaRoot, () => revisions.count(), {});
    // Helper reproducing legacy b1c9719f/c3733e66 save format (no authGeneration / credentialTarget).
    const writeLegacyRevision = async (
      owner: string,
      id: string,
      revision: number,
      payload: Record<string, unknown>,
      name = "Legacy Seedance",
    ) => {
      const { root: execRoot } = await revisions.newest(owner, id, "video");
      if (revision === 1) await revisions.reserveStore(owner, id, "video");
      const envelope = await credentials.seal(owner, id, "seedance-video", payload);
      await revisions.append(execRoot, {
        id,
        name,
        preset: "seedance-video",
        presetVersion: 1,
        kind: "video",
        revision,
        status: "connected",
        enabled: true,
        baseUrl: v1Preset.baseUrl,
        envelope,
      });
    };

    const current = new CreationMediaExecutors(root, {}, send, [v1Preset]);

    // 1) Inline: current rev 1 (A, authGeneration=1) -> legacy rev 2 (B) -> legacy rev 3 (A) -> current rev 4 (A)
    const inlineId = randomUUID();
    await current.save("owner-a", { id: inlineId, preset: "seedance-video", apiKey: "inline-A", revision: 0 });
    const inlineBinding = await current.bind("owner-a", { kind: "video", source: "executor", executorId: inlineId });
    const submitted = await current.submit("owner-a", inlineBinding, "slot-inline", "clip", AbortSignal.timeout(5000));
    expect(submitted).toEqual({ state: "pending", taskId: "r3-task-1" });
    expect(submits).toBe(1);

    await writeLegacyRevision("owner-a", inlineId, 2, { apiKey: "inline-B", baseUrl: v1Preset.baseUrl });
    await writeLegacyRevision("owner-a", inlineId, 3, { apiKey: "inline-A", baseUrl: v1Preset.baseUrl });

    // Even before re-saving on the upgraded version, poll must detect intermediate B via bounded scan.
    const pollsBefore = polls;
    await expect(current.poll("owner-a", inlineBinding, "r3-task-1", AbortSignal.timeout(5000))).rejects.toMatchObject({
      code: "stoppedLocally",
    });
    expect(polls).toBe(pollsBefore);

    // Re-save on upgraded version (rev 4, keeping inline-A): must anchor a new epoch (4), NEVER reset to 1.
    await current.save("owner-a", {
      id: inlineId,
      preset: "seedance-video",
      name: "Upgraded Again",
      revision: 3,
    });
    const restarted = new CreationMediaExecutors(root, {}, send, [v1Preset]);
    await expect(
      restarted.poll("owner-a", inlineBinding, "r3-task-1", AbortSignal.timeout(5000)),
    ).rejects.toMatchObject({ code: "stoppedLocally" });
    expect(polls).toBe(pollsBefore);

    // 2) Shared credentialId: current rev 1 (A) -> legacy rev 2 (B) -> legacy rev 3 (A) -> current rev 4 (A)
    const credA = randomUUID();
    const credB = randomUUID();
    const sharedExecId = randomUUID();
    await restarted.saveCredential("owner-a", {
      id: credA,
      target: "volcengine",
      name: "Cred A",
      apiKey: "shared-A",
      revision: 0,
    });
    await restarted.saveCredential("owner-a", {
      id: credB,
      target: "volcengine",
      name: "Cred B",
      apiKey: "shared-B",
      revision: 0,
    });
    await restarted.save("owner-a", {
      id: sharedExecId,
      preset: "seedance-video",
      credentialId: credA,
      revision: 0,
    });
    const sharedBinding = await restarted.bind("owner-a", {
      kind: "video",
      source: "executor",
      executorId: sharedExecId,
    });
    await writeLegacyRevision("owner-a", sharedExecId, 2, { credentialId: credB, keyRevision: 1 });
    await writeLegacyRevision("owner-a", sharedExecId, 3, { credentialId: credA, keyRevision: 1 });
    await restarted.save("owner-a", {
      id: sharedExecId,
      preset: "seedance-video",
      name: "Shared Upgraded Again",
      revision: 3,
    });
    const reopened = new CreationMediaExecutors(root, {}, send, [v1Preset]);
    await expect(
      reopened.poll("owner-a", sharedBinding, "r3-shared-task", AbortSignal.timeout(5000)),
    ).rejects.toMatchObject({ code: "stoppedLocally" });
    expect(polls).toBe(pollsBefore);

    // 3) Harmless legacy -> current upgrade (same credential continuously) still allows in-flight legacy binding to poll.
    const legacyId = randomUUID();
    await writeLegacyRevision("owner-a", legacyId, 1, { apiKey: "legacy-only", baseUrl: v1Preset.baseUrl });
    const legacyBinding = await reopened.bind("owner-a", { kind: "video", source: "executor", executorId: legacyId });
    await reopened.save("owner-a", {
      id: legacyId,
      preset: "seedance-video",
      name: "Legacy Renamed",
      revision: 1,
    });
    const legacyPoll = await reopened.poll("owner-a", legacyBinding, "r3-legacy-ok", AbortSignal.timeout(5000));
    expect(legacyPoll).toEqual({ state: "pending", taskId: "r3-legacy-ok" });
    expect(polls).toBe(pollsBefore + 1);

    // 4) Missing v1 when v2 has a different provider: valid v1 shared credential waits (versionUnavailable), rotated stops locally.
    const provExecId = randomUUID();
    await reopened.save("owner-a", { id: provExecId, preset: "seedance-video", credentialId: credA, revision: 0 });
    const provBinding = await reopened.bind("owner-a", { kind: "video", source: "executor", executorId: provExecId });
    const v2DifferentService = new CreationMediaExecutors(root, {}, send, [v2DifferentProvider]);
    await expect(
      v2DifferentService.poll("owner-a", provBinding, "r3-provider-change", AbortSignal.timeout(5000)),
    ).rejects.toMatchObject({ code: "versionUnavailable" });
    await reopened.saveCredential("owner-a", {
      id: credA,
      target: "volcengine",
      name: "Cred A",
      apiKey: "shared-A-rotated",
      revision: 1,
    });
    await expect(
      v2DifferentService.poll("owner-a", provBinding, "r3-provider-change", AbortSignal.timeout(5000)),
    ).rejects.toMatchObject({ code: "stoppedLocally" });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}, 20000);
