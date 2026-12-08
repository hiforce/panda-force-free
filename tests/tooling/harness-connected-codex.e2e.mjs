import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { SQLiteHarnessMetadata } from "../../src/server/harness/storage/sqlite.ts";
import { createSystemConnectorFeature } from "../../src/server/system-connectors/feature.ts";
import { HarnessModelConnections } from "../../src/server/harness/model-connections.ts";
import { HarnessRegistry } from "../../src/server/harness/registry.ts";
import { connectedCodexProfile } from "../../src/server/harness/connected-codex-profile.ts";

const root = await mkdtemp(join(tmpdir(), "panda-connected-codex-test-"));
const cwd = join(root, "project");
const admin = { owner: "fixture-owner", administrator: true };
const secret = "fixture-only-upstream-credential";
let requests = 0;
const model = "fixture-codex-model";
const provider = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  async fetch(request) {
    assert.equal(request.headers.get("authorization"), "Bearer " + secret);
    const path = new URL(request.url).pathname;
    if (path === "/v1/models") return Response.json({ data: [{ id: model }] });
    if (path !== "/v1/responses") return new Response(null, { status: 404 });
    const input = await request.json();
    assert.equal(input.model, model);
    const id = "response-" + ++requests;
    const message = {
      id: "message-" + requests,
      type: "message",
      role: "assistant",
      phase: "final_answer",
      content: [{ type: "output_text", text: "Isolated connector reply." }],
    };
    const body = [
      ["response.created", { response: { id, status: "in_progress", output: [] } }],
      ["response.output_item.done", { output_index: 0, item: message }],
      [
        "response.completed",
        {
          response: {
            id,
            status: "completed",
            output: [message],
            usage: { input_tokens: 10, output_tokens: 5, total_tokens: 15 },
          },
        },
      ],
    ]
      .map(([type, payload]) => "event: " + type + "\ndata: " + JSON.stringify({ type, ...payload }) + "\n\n")
      .join("");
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
  const profile = connectedCodexProfile(root, connections, process.env);
  assert(profile, "Native local Codex is required for this tooling acceptance");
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
    name: "Fixture model connector",
    typeId: "model-provider",
    revision: 0,
    enabled: true,
    settings: { baseUrl, model, protocol: "responses" },
    credentials: { apiKey: secret },
  });
  assert.equal((await registry.test(admin, id, saved.revision)).verification, "verified");
  const { receipt } = await harness.create(
    admin,
    {
      profileId: profile.id,
      modelConnectorId: id,
      name: "Connected Codex",
      enabled: true,
      access: "administrators",
      defaultModel: null,
      defaultEffort: null,
    },
    randomUUID(),
  );
  const scopeId = randomUUID();
  const send = async (previous) => {
    const { agent } = await harness.agent(admin, receipt.runtimeId, scopeId, cwd, { persistentConversation: true });
    try {
      const info = await agent.initialize();
      assert.equal(info.currentModel, model);
      assert.deepEqual(info.capabilities.permissionModes, ["ask"]);
      const session = previous ? await agent.load(previous, cwd) : await agent.create(cwd);
      const result = await agent.prompt(
        session,
        { text: "Reply with a short greeting.", model: null, effort: null, attachments: [], operationId: randomUUID() },
        async () => {},
      );
      assert.equal(result.stopReason, "complete");
      return session.id;
    } finally {
      await agent.close();
    }
  };
  const first = await send();
  assert.equal(await send(first), first);
  assert.equal(requests, 2);
  console.log(
    "Real local Codex used the independently registered provider and resumed its native thread; official profile untouched.",
  );
} finally {
  provider.stop(true);
  await store.close();
  await rm(root, { recursive: true, force: true });
}
