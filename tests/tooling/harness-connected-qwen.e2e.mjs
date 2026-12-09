import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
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
const original = "PANDA_NATIVE_STEERING_ORIGINAL";
const supplement = "PANDA_NATIVE_STEERING_SUPPLEMENT";
const held = Promise.withResolvers();
const release = Promise.withResolvers();
let runSettled = false;
let heldRequest = false;
let inTurnSupplement = false;
const toolOriginal = "PANDA_NATIVE_TOOL_STEERING_ORIGINAL";
const toolSupplement = "PANDA_NATIVE_TOOL_STEERING_SUPPLEMENT";
const toolPath = join(cwd, "steering-tool.txt");
let toolIssued = false;
let toolRunSettled = false;
let toolSupplementSeen = false;
const deadline = (promise, ms) => {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(Error("Native steering fixture timed out")), ms);
    }),
  ]).finally(() => clearTimeout(timer));
};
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
    const serialized = JSON.stringify(input.messages);
    if (serialized.includes(supplement) && !runSettled) inTurnSupplement = true;
    const hold = serialized.includes(original) && !serialized.includes(supplement) && !heldRequest;
    if (hold) heldRequest = true;
    const envelope = { id, object: "chat.completion.chunk", created: 1, model };
    if (serialized.includes(toolSupplement) && !toolRunSettled) toolSupplementSeen = true;
    const issueTool = serialized.includes(toolOriginal) && !toolIssued;
    if (issueTool) {
      assert(
        input.tools?.some((tool) => tool.function?.name === "write_file"),
        "Native Qwen did not offer the fixture tool",
      );
      toolIssued = true;
    }
    const chunks = [
      ...(issueTool
        ? [
            {
              ...envelope,
              choices: [
                {
                  index: 0,
                  delta: {
                    role: "assistant",
                    tool_calls: [
                      {
                        index: 0,
                        id: "fixture-tool-call",
                        type: "function",
                        function: {
                          name: "write_file",
                          arguments: JSON.stringify({ file_path: toolPath, content: "fixture" }),
                        },
                      },
                    ],
                  },
                  finish_reason: null,
                },
              ],
            },
          ]
        : [
            {
              ...envelope,
              choices: [
                { index: 0, delta: { role: "assistant", content: "Independent Qwen reply." }, finish_reason: null },
              ],
            },
          ]),
      { ...envelope, choices: [{ index: 0, delta: {}, finish_reason: issueTool ? "tool_calls" : "stop" }] },
      { ...envelope, choices: [], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } },
    ].map((item) => "data: " + JSON.stringify(item) + "\n\n");
    let cancelled = false;
    const body = new ReadableStream({
      async start(controller) {
        controller.enqueue(new TextEncoder().encode(chunks[0]));
        if (hold) {
          held.resolve();
          await release.promise;
        }
        if (!cancelled) {
          for (const item of [...chunks.slice(1), "data: [DONE]\n\n"])
            controller.enqueue(new TextEncoder().encode(item));
          controller.close();
        }
      },
      cancel() {
        cancelled = true;
      },
    });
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
    const primary = agent
      .prompt(
        session,
        {
          text: original,
          attachments: [],
          model: nativeModel,
          effort: null,
          operationId: randomUUID(),
        },
        async (event) => {
          events.push(event);
        },
      )
      .finally(() => {
        runSettled = true;
      });
    primary.catch(() => {});
    await deadline(held.promise, 15000);
    const activeDeadline = Date.now() + 8000;
    while (!agent.steering?.ready()) {
      assert(Date.now() < activeDeadline, "Qwen native steering did not become ready");
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    await deadline(agent.steering.send(session, { text: supplement, attachments: [] }), 24000);
    release.resolve();
    assert.equal((await deadline(primary, 20000)).stopReason, "complete");
    assert(inTurnSupplement, "The real model did not receive the supplement before the original ACP turn settled");
    assert.equal(agent.steering.ready(), false);
    console.log(
      "Native Qwen pull steering delivered a supplement within the same ACP prompt; no second prompt was issued.",
    );
    const permission = Promise.withResolvers();
    const toolRun = agent
      .prompt(
        session,
        {
          text: toolOriginal,
          attachments: [],
          model: nativeModel,
          effort: null,
          operationId: randomUUID(),
        },
        async (event) => {
          if (event.type === "permission") permission.resolve(event);
        },
      )
      .finally(() => {
        toolRunSettled = true;
      });
    toolRun.catch(() => {});
    const approval = await deadline(permission.promise, 15000);
    assert.equal(agent.steering?.ready(), true);
    const steering = agent.steering.send(session, { text: toolSupplement, attachments: [] });
    steering.catch(() => {});
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.equal(agent.steering.ready(), false);
    const allow = approval.options.find((option) => option.kind === "allow_once");
    assert(allow, "Native tool approval must offer a one-time allow");
    await agent.respondPermission(approval.id, allow.id);
    await deadline(steering, 24000);
    assert.equal((await deadline(toolRun, 25000)).stopReason, "complete");
    assert.equal(await readFile(toolPath, "utf8"), "fixture");
    assert(toolSupplementSeen, "Qwen did not include the supplement after the native tool boundary");
    console.log(
      "Native Qwen tool approval and passive steering completed the original turn without cancelling its tool.",
    );
  } finally {
    await agent.close();
  }
  console.log("Real local Qwen Code used the separately registered Chat Completions provider and streamed its reply.");
} finally {
  release.resolve();
  provider.stop(true);
  await store.close();
  await rm(root, { recursive: true, force: true });
}
