import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { SQLiteHarnessMetadata } from "../../src/server/harness/storage/sqlite.ts";
import { HarnessRegistry } from "../../src/server/harness/registry.ts";
import { harnessProfiles } from "../../src/server/harness/profiles.ts";
import { serveHostAgent } from "../../src/server/harness/host.ts";

const root = await mkdtemp(join(tmpdir(), "pf-host-qwen-"));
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
            { index: 0, delta: { role: "assistant", content: "Native host Qwen reply." }, finish_reason: null },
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
let host;
try {
  const home = join(root, "native-home"),
    socketPath = join(root, "host.sock"),
    baseUrl = "http://127.0.0.1:" + provider.port + "/v1";
  await mkdir(cwd);
  await mkdir(join(home, ".qwen"), { recursive: true, mode: 0o700 });
  await writeFile(join(cwd, "fixture.txt"), "Project file remains intact.\n");
  await writeFile(
    join(home, ".qwen/settings.json"),
    JSON.stringify({
      modelProviders: { openai: [{ id: model, name: model, envKey: "FIXTURE_QWEN_API_KEY", baseUrl }] },
      security: { auth: { selectedType: "openai" } },
      model: { name: model },
      general: { enableAutoUpdate: false },
      privacy: { usageStatisticsEnabled: false },
      telemetry: { enabled: false },
      agents: { crossSessionMessaging: false },
      tools: { workflowsEnabled: false, lspEnabled: false },
    }),
    { mode: 0o600 },
  );
  const command = Bun.which("qwen");
  assert(command, "Install the reviewed native Qwen CLI");
  host = await serveHostAgent({
    socketPath,
    command,
    args: ["--acp", "--safe-mode", "--approval-mode", "default"],
    cwd,
    env: {
      PATH: process.env.PATH,
      HOME: home,
      XDG_CONFIG_HOME: join(home, "config"),
      XDG_DATA_HOME: join(home, "data"),
      XDG_CACHE_HOME: join(home, "cache"),
      DISABLE_AUTOUPDATER: "1",
      NO_PROXY: "127.0.0.1",
      FIXTURE_QWEN_API_KEY: secret,
    },
  });
  const profiles = harnessProfiles(
    root,
    {},
    {
      PANDA_FORCE_HOST_HARNESS_PROFILES: JSON.stringify([
        { id: "qwen-host", name: "Local host Qwen", kind: "qwen-code", socketPath },
      ]),
    },
  );
  const registry = new HarnessRegistry(store, profiles);
  await registry.initialize();
  const catalog = await registry.catalog(admin);
  assert(catalog.profiles.some((x) => x.id === "qwen-host" && x.connectionSource === "host"));
  const { receipt } = await registry.create(
    admin,
    {
      profileId: "qwen-host",
      name: "Verified host Qwen",
      enabled: true,
      access: "administrators",
      defaultModel: null,
      defaultEffort: null,
    },
    randomUUID(),
  );
  const { agent } = await registry.agent(admin, receipt.runtimeId, randomUUID(), cwd, { persistentConversation: true });
  try {
    await agent.initialize();
    const session = await agent.create(cwd, { discoverModels: true });
    const selected = session.info?.currentModel;
    assert.equal(selected, model + "(openai)");
    const events = [];
    const response = await agent.prompt(
      session,
      {
        text: "Reply with a short greeting.",
        model: selected,
        effort: null,
        attachments: [],
        operationId: randomUUID(),
      },
      async (event) => events.push(event),
    );
    assert.equal(response.stopReason, "complete");
    assert(requests > 0);
    assert(JSON.stringify(events).includes("Native host Qwen reply."));
  } finally {
    await agent.close();
  }
  console.log(
    "Real native Qwen through the operator-owned Unix socket: discovered, registered, streamed in shared project workspace.",
  );
} finally {
  await host?.close();
  provider.stop(true);
  await store.close();
  await rm(root, { recursive: true, force: true });
}
