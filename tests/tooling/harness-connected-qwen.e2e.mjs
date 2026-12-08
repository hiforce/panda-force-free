import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { SQLiteHarnessMetadata } from "../../src/server/harness/storage/sqlite.ts";
import { createSystemConnectorFeature } from "../../src/server/system-connectors/feature.ts";
import { HarnessModelConnections } from "../../src/server/harness/model-connections.ts";
import { HarnessRegistry } from "../../src/server/harness/registry.ts";
import { connectedQwenProfile } from "../../src/server/harness/connected-qwen-profile.ts";

const root = await mkdtemp(join(tmpdir(), "panda-connected-qwen-test-"));
const cwd = join(root, "project");
const admin = { owner: "fixture-owner", administrator: true };
const secret = "fixture-only-qwen-upstream-credential";
let requests = 0;
const model = "fixture-qwen-model";
const provider = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  async fetch(request) {
    assert.equal(request.headers.get("authorization"), "Bearer " + secret);
    const path = new URL(request.url).pathname;
    if (path === "/v1/models") return Response.json({ data: [{ id: model }] });
    if (path !== "/v1/chat/completions") return new Response(null, { status: 404 });
    const input = await request.json();
    assert.equal(input.model, model);
    const id = "fixture-" + ++requests;
    const envelope = { id, object: "chat.completion.chunk", created: 1, model };
    const body =
      [
        {
          ...envelope,
          choices: [
            { index: 0, delta: { role: "assistant", content: "Independent Qwen reply." }, finish_reason: null },
          ],
        },
        { ...envelope, choices: [{ index: 0, delta: {}, finish_reason: "stop" }] },
        { ...envelope, choices: [], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } },
      ]
        .map((item) => "data: " + JSON.stringify(item) + "\n\n")
        .join("") + "data: [DONE]\n\n";
    return new Response(body, { headers: { "content-type": "text/event-stream" } });
  },
});
const store = new SQLiteHarnessMetadata(join(root, "metadata.sqlite"));
try {
  await mkdir(cwd);
  const baseUrl = "http://127.0.0.1:" + provider.port + "/v1";
  const registry = createSystemConnectorFeature({
    stateRoot: root,
    metadata: store,
    principal: () => admin,
    env: { PANDA_FORCE_MODEL_CONNECTOR_URLS: JSON.stringify([baseUrl]) },
  }).registry;
  const connections = new HarnessModelConnections(registry);
  const profile = connectedQwenProfile(root, connections, process.env);
  assert(profile, "Native local Qwen is required for this tooling acceptance");
  const harness = new HarnessRegistry(
    store,
    [
      {
        id: "codex",
        name: "Unmodified official profile",
        kind: "codex",
        deployment: "local",
        factory: {
          create() {
            assert.fail("Shared official account must never launch");
          },
        },
      },
      profile,
    ],
    connections,
  );
  await harness.initialize();
  const id = randomUUID();
  const saved = await registry.save(admin, {
    id,
    name: "Fixture Qwen connector",
    typeId: "model-provider",
    revision: 0,
    enabled: true,
    settings: { baseUrl, model, protocol: "chat-completions" },
    credentials: { apiKey: secret },
  });
  assert.equal((await registry.test(admin, id, saved.revision)).verification, "verified");
  const { receipt } = await harness.create(
    admin,
    {
      profileId: profile.id,
      modelConnectorId: id,
      name: "Connected Qwen",
      enabled: true,
      access: "administrators",
      defaultModel: null,
      defaultEffort: null,
    },
    randomUUID(),
  );
  const scopeId = randomUUID();
  const { agent } = await harness.agent(admin, receipt.runtimeId, scopeId, cwd, { persistentConversation: true });
  try {
    const info = await agent.initialize();
    assert.deepEqual(info.capabilities.permissionModes, ["ask", "plan"]);
    const session = await agent.create(cwd, { discoverModels: true });
    console.log(
      "Discovered native model:",
      session.info?.currentModel,
      session.info?.models.map((item) => item.id).join(","),
    );
    const nativeModel = session.info?.currentModel;
    assert.equal(nativeModel, model + "(openai)");
    const events = [];
    const result = await agent.prompt(
      session,
      {
        text: "Reply with a short greeting.",
        model: nativeModel,
        effort: null,
        attachments: [],
        operationId: randomUUID(),
      },
      async (event) => {
        events.push(event);
      },
    );
    assert.equal(result.stopReason, "complete");
    assert(requests > 0);
    assert(JSON.stringify(events).includes("Independent Qwen reply."));
  } finally {
    await agent.close();
  }
  console.log("Real local Qwen Code used the separately registered Chat Completions provider and streamed its reply.");
} finally {
  provider.stop(true);
  await store.close();
  await rm(root, { recursive: true, force: true });
}
