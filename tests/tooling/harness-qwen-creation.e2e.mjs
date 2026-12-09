import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { qwenCodeProfiles } from "../../src/server/harness/qwen-code-profile.ts";
import { HarnessRegistry } from "../../src/server/harness/registry.ts";
import { applicationRuntimes } from "../../src/server/harness/application.ts";
import { SQLiteHarnessMetadata } from "../../src/server/harness/storage/sqlite.ts";
import { connectedQwenProfile } from "../../src/server/harness/connected-qwen-profile.ts";
import { HarnessModelConnections } from "../../src/server/harness/model-connections.ts";
import { createSystemConnectorFeature } from "../../src/server/system-connectors/feature.ts";
import { harnessCreationCapabilities } from "../../src/server/harness/creation-capabilities.ts";

const root = await mkdtemp(join(tmpdir(), "panda-qwen-creation-"));
const admin = { owner: "fixture-owner", administrator: true };
const model = "fixture-model";
const tool = "panda_creation_probe";
let modelCalls = 0;
let ordinaryUsageProbe = false;
let providerFailure;
const provider = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  async fetch(request) {
    try {
      assert.equal(request.headers.get("authorization"), "Bearer fixture-only-token");
      const path = new URL(request.url).pathname;
      if (path === "/v1/models") return Response.json({ data: [{ id: model }] });
      if (path !== "/v1/chat/completions") return new Response(null, { status: 404 });
      const input = await request.json();
      assert.equal(input.model, model);
      const tools = input.tools?.map((entry) => entry.function.name) ?? [];
      assert.equal(input.stream, true);
      assert.equal(input.stream_options?.include_usage, true);
      if (!ordinaryUsageProbe) {
        assert.equal(tools.length, 1, "Only the application tool may be advertised, got " + tools.join(", "));
        assert(tools[0].endsWith(tool));
      }
      const id = "fixture-" + ++modelCalls;
      const envelope = { id, object: "chat.completion.chunk", created: 1, model };
      const reply = ordinaryUsageProbe || input.messages.some((message) => message.role === "tool");
      const chunks = reply
        ? [
            { delta: { role: "assistant", content: "Creation receipt acknowledged." }, finish_reason: null },
            { delta: {}, finish_reason: "stop" },
          ]
        : [
            {
              delta: {
                role: "assistant",
                tool_calls: [
                  { index: 0, id: "call_fixture", type: "function", function: { name: tools[0], arguments: "{}" } },
                ],
              },
              finish_reason: null,
            },
            { delta: {}, finish_reason: "tool_calls" },
          ];
      const body =
        [
          ...chunks.map((choice) => ({ ...envelope, choices: [{ index: 0, ...choice }] })),
          { ...envelope, choices: [], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } },
        ]
          .map((item) => "data: " + JSON.stringify(item) + "\n\n")
          .join("") + "data: [DONE]\n\n";
      return new Response(body, { headers: { "content-type": "text/event-stream" } });
    } catch (error) {
      providerFailure = error;
      console.error("Fixture:", error.message);
      return Response.json({ error: { message: "Fixture rejected the application request" } }, { status: 400 });
    }
  },
});
const store = new SQLiteHarnessMetadata(join(root, "harness.sqlite"));
try {
  const settingsFile = join(root, "provider.json");
  const command = Bun.which("qwen");
  assert(command, "Pinned native Qwen CLI required");
  await writeFile(
    settingsFile,
    JSON.stringify({
      modelProviders: {
        openai: [{ id: model, envKey: "QWEN_CODE_API_KEY", baseUrl: "http://127.0.0.1:" + provider.port + "/v1" }],
      },
      security: { auth: { selectedType: "openai" } },
      model: { name: model },
    }),
    { mode: 0o600 },
  );
  const profiles = qwenCodeProfiles(root, {
    PATH: process.env.PATH,
    QWEN_CODE_API_KEY: "fixture-only-token",
    PANDA_FORCE_QWEN_CODE_HARNESS_PROFILES: JSON.stringify([
      { id: "qwen-local", name: "Local Qwen", command, settingsFile, deployment: "container" },
    ]),
  });
  const baseUrl = "http://127.0.0.1:" + provider.port + "/v1";
  const connectorRegistry = createSystemConnectorFeature({
    stateRoot: root,
    metadata: store,
    principal: () => admin,
    env: { PANDA_FORCE_MODEL_CONNECTOR_URLS: JSON.stringify([baseUrl]) },
  }).registry;
  const connections = new HarnessModelConnections(connectorRegistry);
  const connected = connectedQwenProfile(root, connections, { PATH: process.env.PATH });
  assert(connected);
  const registry = new HarnessRegistry(store, [...profiles, connected], connections);
  await registry.initialize();
  const scratchRoot = join(root, "scratch");
  await mkdir(scratchRoot);
  const port = applicationRuntimes({
    registry,
    scratchRoot,
    principal: async () => admin,
    codex() {
      throw Error("Unexpected Codex");
    },
  });
  const runtime = (await registry.catalog(admin)).runtimes[0];
  assert.equal(runtime.creationSupported, true);
  assert.equal(runtime.creationEnabled, false);
  assert.equal((await port.catalog(admin.owner, "creation")).runtimes.length, 0);
  await assert.rejects(
    registry.configure(
      { owner: "member", administrator: false },
      {
        id: runtime.id,
        revision: runtime.revision,
        name: runtime.name,
        profileId: runtime.profileId,
        enabled: true,
        creationEnabled: true,
        access: "administrators",
        defaultModel: null,
        defaultEffort: null,
      },
    ),
    (error) => error?.code === "forbidden",
  );
  await registry.configure(admin, {
    id: runtime.id,
    revision: runtime.revision,
    name: runtime.name,
    profileId: runtime.profileId,
    enabled: true,
    creationEnabled: true,
    creationImageUnderstanding: false,
    access: "administrators",
    defaultModel: null,
    defaultEffort: null,
  });
  assert.equal((await port.catalog(admin.owner, "bots")).runtimes.length, 0);
  assert.equal((await port.catalog(admin.owner, "creation")).runtimes[0].id, runtime.id);
  const discovered = await port.discover(admin.owner, runtime.id, "creation");
  const capabilities = await harnessCreationCapabilities(discovered);
  assert(
    capabilities.text && capabilities.applicationTools && !capabilities.imageUnderstanding && !capabilities.nativeImage,
  );
  assert.equal(
    (await harnessCreationCapabilities({ ...discovered, creationImageUnderstanding: true })).imageUnderstanding,
    true,
  );
  async function execute(runtimeView) {
    const selection = { runtimeId: runtimeView.id, model: runtimeView.models[0].id, effort: "" };
    const initialModelCalls = modelCalls;
    let calls = 0;
    const result = await port.engine(admin.owner, selection, root, "creation").run(
      {
        instructions:
          "Use the application probe to save the fixture receipt. Only the supplied application tool is permitted.",
        prompt: "Save a sample creation receipt.",
        tools: [
          { name: tool, description: "Save a sample local receipt", inputSchema: { type: "object", properties: {} } },
        ],
      },
      {
        signal: AbortSignal.timeout(30000),
        started() {},
        async call(value) {
          assert.equal(value.name, tool);
          calls++;
          return { success: true, text: "Fixture receipt saved" };
        },
      },
    );
    if (providerFailure) throw providerFailure;
    assert.equal(result.status, "completed");
    assert.equal(calls, 1);
    assert(modelCalls - initialModelCalls >= 2 && modelCalls - initialModelCalls <= 4);
  }
  await execute(discovered);
  const active = (await registry.catalog(admin)).runtimes[0];
  await registry.configure(admin, {
    id: active.id,
    revision: active.revision,
    name: active.name,
    profileId: active.profileId,
    enabled: true,
    creationEnabled: false,
    access: "administrators",
    defaultModel: null,
    defaultEffort: null,
  });
  assert.equal((await port.catalog(admin.owner, "creation")).runtimes.length, 0);
  assert.equal((await registry.catalog(admin)).runtimes[0].enabled, true);
  console.log("Native local Qwen creation opted in, discovered and used only the authorized scoped application tool.");
  const connectorId = randomUUID();
  const saved = await connectorRegistry.save(admin, {
    id: connectorId,
    name: "Fixture Qwen connector",
    typeId: "model-provider",
    revision: 0,
    enabled: true,
    settings: { baseUrl, model, protocol: "chat-completions" },
    credentials: { apiKey: "fixture-only-token" },
  });
  assert.equal((await connectorRegistry.test(admin, connectorId, saved.revision)).verification, "verified");
  const { receipt } = await registry.create(
    admin,
    {
      profileId: connected.id,
      modelConnectorId: connectorId,
      name: "Connected local Qwen",
      enabled: true,
      creationEnabled: true,
      access: "administrators",
      defaultModel: null,
      defaultEffort: null,
    },
    randomUUID(),
  );
  const connectedView = await port.discover(admin.owner, receipt.runtimeId, "creation");
  await execute(connectedView);
  console.log("Native connector Qwen creation used the same scoped tool path through the registered model gateway.");
  // An ordinary native ACP turn receives usage in streaming metadata, not its terminal reply.
  ordinaryUsageProbe = true;
  const ordinary = await registry.agent(admin, runtime.id, "usage-probe-" + randomUUID(), scratchRoot);
  try {
    await ordinary.agent.initialize();
    const session = await ordinary.agent.create(scratchRoot);
    const before = modelCalls;
    const response = await ordinary.agent.prompt(
      session,
      {
        text: "Reply with a simple acknowledgement.",
        attachments: [],
        model: null,
        effort: null,
        operationId: randomUUID(),
      },
      async () => {},
    );
    const requests = modelCalls - before;
    if (providerFailure) throw providerFailure;
    assert.equal(response.stopReason, "complete");
    assert(requests > 0 && requests <= 4);
    assert.equal(response.usage?.inputTokens, requests * 10);
    assert.equal(response.usage?.outputTokens, requests * 5);
    assert.equal(response.usage?.totalTokens, requests * 15);
    console.log("Native Qwen streaming usage was captured without enabling telemetry.");
  } finally {
    await ordinary.agent.close();
  }
} finally {
  provider.stop(true);
  await store.close();
  await rm(root, { recursive: true, force: true });
}
