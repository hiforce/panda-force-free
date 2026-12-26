import { afterEach, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HarnessPermissionPreferences } from "../../src/client/harness/permission-preferences.js";
import { runtimeMark } from "../../src/client/harness/settings-presentation.js";
import { applicationRuntimeRoutes } from "../../src/server/engines/application-tools/runtime-routes.js";
import type { ApplicationRuntimePort } from "../../src/server/engines/application-tools/runtime-port.js";
import { AcpSessionAgent } from "../../src/server/harness/adapters/acp-session.js";
import { createApplicationCatalog } from "../../src/server/harness/application-catalog.js";
import { HarnessConversations } from "../../src/server/harness/conversations.js";
import { key, type StoredConversation } from "../../src/server/harness/conversation-state.js";
import { harnessCreationCapabilities } from "../../src/server/harness/creation-capabilities.js";
import type { HarnessAgent, HarnessAgentInfo } from "../../src/server/harness/ports.js";
import { assembleHarnessProfiles } from "../../src/server/harness/profiles.js";
import type { HarnessProfileProvider } from "../../src/server/harness/profile-provider.js";
import { decode } from "../../src/server/harness/records.js";
import { HarnessRegistry } from "../../src/server/harness/registry.js";
import { JsonlHarnessHistory } from "../../src/server/harness/storage/history.js";
import { SQLiteHarnessMetadata } from "../../src/server/harness/storage/sqlite.js";
import { createRouter } from "../../src/server/http/router.js";
import { installedHarnessType, installedHarnessTypes } from "../../src/server/plugins/harness-types.js";
import { SystemPluginCatalog, type SystemPluginDefinition } from "../../src/server/plugins/system-catalog.js";
import {
  HARNESS_PERMISSION_MODES,
  parseHarnessProviderDescriptor,
  type HarnessPermissionMode,
  type HarnessProviderDescriptor,
  type HarnessRuntimeView,
} from "../../src/shared/harness/contracts.js";

const admin = { owner: "admin", administrator: true };
const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function temporaryDir(prefix: string) {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  cleanups.push(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

async function eventually<T>(check: () => Promise<T | false | null | undefined>, timeoutMs = 10_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await check();
    if (value) return value;
    await Bun.sleep(20);
  }
  throw new Error("Timed out waiting for condition");
}

function acmeManifest(overrides: Partial<SystemPluginDefinition> = {}): SystemPluginDefinition {
  return {
    schemaVersion: 1,
    category: "harness",
    typeId: "acme-acp",
    revision: 1,
    adapterId: "acme-acp",
    order: 99,
    data: {
      name: "Acme ACP",
      protocol: "acp/1",
      sources: ["process"],
      presentation: {
        glyph: "compass",
      },
      creation: {
        text: true,
        applicationTools: true,
        imageUnderstanding: true,
        nativeImage: null,
        nativeVideo: false,
      },
    },
    ...overrides,
  };
}

/** Real stdio JSON-RPC ACP child process covering discovery, permission, usage, resume, steering, and cancel. */
const isolatedAcpScript = `#!/usr/bin/env bun
import { createInterface } from "node:readline";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const stateDir = process.env.ACME_STATE_DIR;
if (!stateDir) throw new Error("Missing ACME_STATE_DIR");
mkdirSync(stateDir, { recursive: true });

let session = null;
let pendingPermission = null;
let heldPrompt = null;
let requestCounter = 100;

const send = (payload) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...payload }) + "\\n");
const update = (body) => send({ method: "session/update", params: { sessionId: session.id, update: body } });
const sessionFile = (id) => join(stateDir, id + ".json");

function configOptions() {
  return [
    {
      id: "model",
      currentValue: session.model,
      options: [
        { value: "acme-fast", name: "Acme Fast", _meta: { totalContextTokens: 65536, maxOutputTokens: 8192 } },
        { value: "acme-pro", name: "Acme Pro", _meta: { totalContextTokens: 131072, maxOutputTokens: 16384 } },
      ],
    },
    {
      id: "mode",
      currentValue: session.mode,
      options: [
        { value: "default", name: "Ask" },
        { value: "plan", name: "Plan" },
        { value: "auto-edit", name: "Accept edits" },
      ],
    },
    {
      id: "reasoning_effort",
      currentValue: session.effort,
      options:
        session.model === "acme-pro"
          ? [
              { value: "low", name: "Low" },
              { value: "high", name: "High" },
            ]
          : [{ value: "low", name: "Low" }],
    },
  ];
}

function saveSession() {
  writeFileSync(sessionFile(session.id), JSON.stringify(session));
}

createInterface({ input: process.stdin }).on("line", (line) => {
  const frame = JSON.parse(line);
  const { id, method, params = {} } = frame;

  if (!method && pendingPermission && pendingPermission.requestId === id) {
    const approved = frame.result?.outcome?.outcome === "selected";
    const { promptId } = pendingPermission;
    pendingPermission = null;
    update({ sessionUpdate: "tool_call_update", toolCallId: "acme-tool-1", status: approved ? "completed" : "failed" });
    update({ sessionUpdate: "usage_update", used: 3200, size: 65536 });
    update({
      sessionUpdate: "agent_message_chunk",
      content: { type: "text", text: approved ? "Acme approved and ran." : "Acme denied." },
    });
    session.turns.push("turn-1");
    saveSession();
    send({
      id: promptId,
      result: {
        stopReason: "end_turn",
        usage: { inputTokens: 1200, outputTokens: 200, totalTokens: 1400 },
      },
    });
    return;
  }

  if (method === "initialize") {
    send({
      id,
      result: {
        protocolVersion: 1,
        agentInfo: { name: "acme-acp", version: "1.0.0" },
        agentCapabilities: {
          promptCapabilities: { image: true, embeddedContext: true },
          sessionCapabilities: { resume: {} },
        },
        _meta: { steering: { supported: true, idleBehavior: "promptRequired" } },
      },
    });
    return;
  }

  if (method === "session/new") {
    session = { id: "acme-" + randomUUID(), model: "acme-fast", mode: "default", effort: "low", turns: [] };
    saveSession();
    send({ id, result: { sessionId: session.id, configOptions: configOptions() } });
    return;
  }

  if (method === "session/resume") {
    const file = sessionFile(params.sessionId);
    if (!existsSync(file)) {
      send({ id, error: { code: -32004, message: "Session not found" } });
      return;
    }
    session = JSON.parse(readFileSync(file, "utf8"));
    send({ id, result: { sessionId: session.id, configOptions: configOptions() } });
    return;
  }

  if (method === "session/set_config_option") {
    if (params.configId === "model") {
      session.model = params.value;
      if (session.model === "acme-fast") session.effort = "low";
    } else if (params.configId === "mode") {
      session.mode = params.value;
    } else if (params.configId === "reasoning_effort") {
      session.effort = params.value;
    }
    saveSession();
    send({ id, result: { configOptions: configOptions() } });
    return;
  }

  if (method === "session/prompt") {
    const promptText = (params.prompt || [])
      .filter((block) => block.type === "text")
      .map((block) => block.text)
      .join("\\n");
    if (promptText.includes("acme.permission")) {
      const requestId = ++requestCounter;
      pendingPermission = { requestId, promptId: id };
      update({ sessionUpdate: "tool_call", toolCallId: "acme-tool-1", title: "Run acme tool", status: "in_progress" });
      send({
        id: requestId,
        method: "session/request_permission",
        params: {
          sessionId: session.id,
          toolCall: { toolCallId: "acme-tool-1", title: "Allow Acme tool?" },
          options: [
            { optionId: "allow", name: "Allow once", kind: "allow_once" },
            { optionId: "deny", name: "Deny", kind: "reject_once" },
          ],
        },
      });
      return;
    }
    if (promptText.includes("acme.resume")) {
      update({
        sessionUpdate: "agent_message_chunk",
        content: { type: "text", text: "Resumed turns=" + session.turns.length + " model=" + session.model },
      });
      session.turns.push("turn-resume");
      saveSession();
      send({ id, result: { stopReason: "end_turn" } });
      return;
    }
    if (promptText.includes("acme.steer") || promptText.includes("acme.cancel")) {
      heldPrompt = { id };
      update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Holding turn. " } });
      return;
    }
    update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Acme echo." } });
    send({ id, result: { stopReason: "end_turn" } });
    return;
  }

  if (method === "_session/steering") {
    if (!heldPrompt) {
      send({ id, result: { outcome: "promptRequired" } });
      return;
    }
    const steered = (params.prompt || [])
      .filter((block) => block.type === "text")
      .map((block) => block.text)
      .join(" ");
    const target = heldPrompt;
    heldPrompt = null;
    send({ id, result: { outcome: "injected" } });
    update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Steered: " + steered } });
    send({ id: target.id, result: { stopReason: "end_turn" } });
    return;
  }

  if (method === "session/cancel") {
    if (heldPrompt) {
      const target = heldPrompt;
      heldPrompt = null;
      send({ id: target.id, result: { stopReason: "cancelled" } });
    }
    return;
  }

  if (id !== undefined) send({ id, error: { code: -32601, message: "Method not found" } });
});
`;

test("B1: HarnessProviderDescriptor validates all installed providers and fails closed on invalid manifests or mismatched connector protocols", () => {
  const installed = installedHarnessTypes();
  expect(installed.map((entry) => entry.kind)).toEqual([
    "codex",
    "grok-build",
    "zcode",
    "antigravity",
    "claude-code",
    "minimax-code",
    "qwen-code",
  ]);
  expect(installed.map((entry) => [entry.kind, entry.presentation.glyph])).toEqual([
    ["codex", "terminal"],
    ["grok-build", "code"],
    ["zcode", "command"],
    ["antigravity", "compass"],
    ["claude-code", "sparkles"],
    ["minimax-code", "bot"],
    ["qwen-code", "messageSquare"],
  ]);

  const claude = installedHarnessType("claude-code");
  expect(claude.presentation.permissions?.showUnavailableModes).toBe(true);
  expect(claude.presentation.permissions?.modeLabels?.["always-approve"]).toEqual([
    "harness.permissionClaudeAuto",
    "harness.permissionClaudeAutoDescription",
  ]);
  expect(claude.presentation.permissions?.unavailableReasons).toEqual({
    notOffered: "harness.permissionClaudeNotOffered",
    fullAccessRestricted: "harness.permissionClaudeFullRestricted",
  });

  // Fail closed on unreviewed protocol, glyph, i18n message key, unknown fields, duplicate sources, or adapter mismatch.
  const base = acmeManifest();
  for (const invalid of [
    { ...base, adapterId: "other-id" },
    { ...base, data: { ...base.data, protocol: "custom/99" } },
    { ...base, data: { ...base.data, sources: [] } },
    { ...base, data: { ...base.data, sources: ["process", "process"] } },
    { ...base, data: { ...base.data, modelConnectorProtocol: "anthropic" } },
    { ...base, data: { ...base.data, presentation: { glyph: "arbitrary-svg" } } },
    {
      ...base,
      data: {
        ...base.data,
        presentation: {
          glyph: "plug",
          permissions: {
            showUnavailableModes: true,
            modeLabels: { ask: ["harness.permissionAsk", "not.a.reviewed.key"] },
          },
        },
      },
    },
    { ...base, data: { ...base.data, unexpected: true } },
    { ...base, data: { ...base.data, creation: { text: true } } },
  ]) {
    expect(parseHarnessProviderDescriptor(invalid)).toBeNull();
  }

  // Profile cannot claim a modelConnectorProtocol that contradicts its reviewed descriptor.
  const catalog = new SystemPluginCatalog([base]);
  const badProvider: HarnessProfileProvider = {
    kind: "acme-acp",
    register: () => ({
      initialProfiles: () => [
        {
          id: "acme-bad-connector",
          name: "Acme",
          kind: "acme-acp",
          deployment: "local",
          modelConnectorProtocol: "chat-completions",
          factory: { create: async () => ({}) as never },
        },
      ],
    }),
  };
  expect(() =>
    assembleHarnessProfiles(catalog, [badProvider], {
      stateRoot: "/tmp",
      driver: {} as never,
      env: {},
    }),
  ).toThrow();

  // Profile cannot claim a connectionSource not allowed by its reviewed descriptor.
  const badSourceProvider: HarnessProfileProvider = {
    kind: "acme-acp",
    register: () => ({
      initialProfiles: () => [
        {
          id: "acme-remote",
          name: "Acme Remote",
          kind: "acme-acp",
          deployment: "remote",
          connectionSource: "remote",
          factory: { create: async () => ({}) as never },
        },
      ],
    }),
  };
  expect(() =>
    assembleHarnessProfiles(catalog, [badSourceProvider], {
      stateRoot: "/tmp",
      driver: {} as never,
      env: {},
    }),
  ).toThrow();
});

test("B1: Web presentation and creation capabilities are driven by reviewed descriptors and strictly narrow native capabilities", async () => {
  // 1. runtimeMark uses descriptor presentation glyph and safely falls back to plug without brand maps.
  const claudeDescriptor = installedHarnessType("claude-code");
  const acmeDescriptor = parseHarnessProviderDescriptor(acmeManifest())!;
  expect(runtimeMark({ presentation: acmeDescriptor.presentation })).toContain("harness-runtime-mark");
  expect(runtimeMark({ presentation: claudeDescriptor.presentation })).not.toBe(
    runtimeMark({ presentation: acmeDescriptor.presentation }),
  );
  expect(runtimeMark(undefined)).toBe(runtimeMark({ presentation: { glyph: "plug" } }));

  // 2. Permission preferences read descriptor presentation rather than runtime.kind brand checks.
  const baseView = {
    sessionId: "s1",
    model: "",
    effort: "",
    permission: "",
    models: [],
    permissions: [{ id: "full-access", label: "Full", description: "Full", allowed: false }],
  };
  const claudePrefs = new HarnessPermissionPreferences((id) => id, {
    capture: () => ({
      id: "c1",
      sessionId: "harness:c1",
      managed: true,
      conversation: undefined,
      runtime: {
        id: "claude-rt",
        presentation: claudeDescriptor.presentation,
        capabilities: { permissionModes: ["ask", "plan", "always-approve", "full-access"] },
      },
    }),
    save: async () => {},
    changed: () => {},
  });
  const claudeControls = claudePrefs.controls(baseView);
  expect(claudeControls.permissions.map((p) => p.id)).toEqual([...HARNESS_PERMISSION_MODES]);
  expect(claudeControls.permissions.find((p) => p.id === "always-approve")?.label).toBe("harness.permissionClaudeAuto");
  expect(claudeControls.permissions.find((p) => p.id === "accept-edits")?.unavailableReason).toBe(
    "harness.permissionClaudeNotOffered",
  );
  expect(claudeControls.permissions.find((p) => p.id === "full-access")?.unavailableReason).toBe(
    "harness.permissionClaudeFullRestricted",
  );

  // Brand-new provider without brand code shows exactly its discovered offered modes.
  const acmePrefs = new HarnessPermissionPreferences((id) => id, {
    capture: () => ({
      id: "c2",
      sessionId: "harness:c2",
      managed: true,
      conversation: undefined,
      runtime: {
        id: "acme-rt",
        presentation: acmeDescriptor.presentation,
        capabilities: { permissionModes: ["ask", "accept-edits", "plan"] satisfies HarnessPermissionMode[] },
      },
    }),
    save: async () => {},
    changed: () => {},
  });
  const acmeControls = acmePrefs.controls(baseView);
  expect(acmeControls.permissions.map((p) => p.id)).toEqual(["ask", "accept-edits", "plan"]);
  expect(acmeControls.permissions.find((p) => p.id === "accept-edits")?.description).toBe(
    "harness.permissionAcceptEditsDescription",
  );

  // 3. Creation capabilities fail closed for unreviewed kinds and strictly narrow native capabilities.
  const acmeRuntime: HarnessRuntimeView = {
    id: "acme-rt",
    name: "Acme ACP",
    kind: "acme-acp",
    profileId: "acme-process",
    enabled: true,
    creationEnabled: true,
    creationSupported: true,
    creationImageUnderstanding: true,
    revision: 1,
    defaultModel: "acme-fast",
    defaultEffort: null,
    access: "administrators",
    createdAt: 1000,
    updatedAt: 1000,
    deployment: "local",
    connectionSource: "process",
    presentation: acmeDescriptor.presentation,
    status: "ready",
    isDefault: false,
    protocol: "acp/1",
    models: [{ id: "acme-fast", name: "Acme Fast", efforts: [] }],
    capabilities: {
      text: true,
      imageInput: false,
      fileInput: true,
      tools: true,
      permissions: true,
      load: true,
      models: true,
      imageGeneration: "unknown",
    },
  };
  // Without reviewed creation descriptor: fails closed even when operator sets creationEnabled=true.
  expect(await harnessCreationCapabilities(acmeRuntime)).toMatchObject({
    text: false,
    applicationTools: false,
    imageUnderstanding: false,
    nativeImage: false,
    nativeImageStatus: "unsupported",
  });
  // With reviewed creation descriptor: operator creationImageUnderstanding=true still cannot grant missing imageInput!
  expect(await harnessCreationCapabilities(acmeRuntime, undefined, undefined, acmeDescriptor)).toMatchObject({
    text: true,
    applicationTools: true,
    imageUnderstanding: false,
    nativeImage: false,
    nativeImageStatus: "unsupported",
  });
  // When adapter discovers imageInput=true, operator creationImageUnderstanding=false can still narrow it back down.
  const withImageInput: HarnessRuntimeView = {
    ...acmeRuntime,
    capabilities: { ...acmeRuntime.capabilities!, imageInput: true },
  };
  expect(await harnessCreationCapabilities(withImageInput, undefined, undefined, acmeDescriptor)).toMatchObject({
    imageUnderstanding: true,
  });
  expect(
    await harnessCreationCapabilities(
      { ...withImageInput, creationImageUnderstanding: false },
      undefined,
      undefined,
      acmeDescriptor,
    ),
  ).toMatchObject({
    imageUnderstanding: false,
  });
});

test("B1 acceptance: isolated ACP provider completes registration, model list, permission, usage, resume, steering, and cancel without modifying registry or client brand branches", async () => {
  const root = await temporaryDir("panda-b1-acme-");
  const scriptPath = join(root, "acme-acp-fixture.mjs");
  const stateDir = join(root, "acme-native-state");
  await writeFile(scriptPath, isolatedAcpScript, { mode: 0o700 });
  await chmod(scriptPath, 0o700);

  const catalog = new SystemPluginCatalog([acmeManifest()]);
  const acmeProvider: HarnessProfileProvider = {
    kind: "acme-acp",
    register: (_context, descriptor?: HarnessProviderDescriptor) => ({
      initialProfiles: () => [
        {
          id: "acme-process",
          name: descriptor?.name ?? "Acme ACP",
          kind: "acme-acp",
          deployment: "local",
          connectionSource: "process",
          factory: {
            create: async (_runtime, scope) =>
              new AcpSessionAgent(
                {
                  command: scriptPath,
                  cwd: scope.cwd,
                  env: { PATH: process.env.PATH, ACME_STATE_DIR: stateDir },
                },
                {
                  args: [],
                  effortId: "reasoning_effort",
                  permissionMode: "ask",
                  permissionModes: ["ask", "accept-edits", "plan"],
                  nativeModes: { ask: "default", "accept-edits": "auto-edit", plan: "plan" },
                },
              ),
          },
        },
      ],
    }),
  };

  const profiles = assembleHarnessProfiles(catalog, [acmeProvider], {
    stateRoot: root,
    driver: {} as never,
    env: {},
  });
  expect(profiles).toHaveLength(1);
  expect(profiles[0]?.presentation).toEqual({ glyph: "compass" });

  const metadata = new SQLiteHarnessMetadata(join(root, "harness.sqlite"));
  const registry = new HarnessRegistry(metadata, profiles);
  await registry.initialize();
  const conversations = new HarnessConversations({
    metadata,
    history: new JsonlHarnessHistory(join(root, "history")),
    registry,
    workspace: async () => root,
    authorize: async () => {},
    attachments: async () => [],
  });
  cleanups.push(async () => {
    await conversations.close();
    metadata.close();
  });

  // 1. Probe discovers models, efforts, context limits, and projects presentation metadata cleanly.
  const probed = await registry.probe(admin, "acme-process", root);
  expect(probed.runtimes).toHaveLength(1);
  expect(probed.runtimes[0]).toMatchObject({
    id: "acme-process",
    kind: "acme-acp",
    status: "ready",
    protocol: "acp/1",
    presentation: { glyph: "compass" },
  });
  expect(probed.runtimes[0]?.models).toEqual([
    {
      id: "acme-fast",
      name: "Acme Fast",
      isDefault: true,
      defaultEffort: "low",
      efforts: [{ id: "low", name: "Low" }],
      contextTokens: 65_536,
      maxOutputTokens: 8192,
    },
    {
      id: "acme-pro",
      name: "Acme Pro",
      isDefault: false,
      defaultEffort: "low",
      efforts: [
        { id: "low", name: "Low" },
        { id: "high", name: "High" },
      ],
      contextTokens: 131_072,
      maxOutputTokens: 16_384,
    },
  ]);

  // 2. Permission approval + measured usage + persisted native context occupancy.
  const created = await conversations.create(admin, { runtimeId: "acme-process" });
  const convId = created.conversation.id;
  const turn1 = await conversations.submit(admin, convId, {
    requestId: randomUUID(),
    text: "acme.permission",
    model: "acme-fast",
  });
  const pendingPermission = await eventually(async () => {
    const snap = await conversations.snapshot(admin, convId);
    return snap.permissions[0] ?? false;
  });
  expect(pendingPermission.title).toBe("Allow Acme tool?");
  await conversations.permission(admin, convId, pendingPermission.id, "allow");

  const afterTurn1 = await eventually(async () => {
    const snap = await conversations.snapshot(admin, convId);
    return snap.conversation.activeRunId === null && snap.run?.id === turn1.runId && snap.run?.status === "complete"
      ? snap
      : false;
  });
  expect(afterTurn1.messages.filter((m) => m.role === "assistant").map((m) => m.text)).toEqual([
    "Acme approved and ran.",
  ]);
  expect(afterTurn1.tokenUsage?.total).toEqual({ inputTokens: 1200, outputTokens: 200, totalTokens: 1400 });
  const storedAfterTurn1 = decode<StoredConversation>(await metadata.read(key(convId)))!;
  expect(storedAfterTurn1.bindings[0]?.contextObservation).toMatchObject({
    source: "provider",
    occupiedTokens: 3200,
    contextWindow: 65_536,
    runtimeId: "acme-process",
    model: "acme-fast",
  });

  // 3. Reconnect / resume spawns a new ACP child process and resumes the persisted native session.
  const turn2 = await conversations.submit(admin, convId, {
    requestId: randomUUID(),
    text: "acme.resume",
    model: "acme-pro",
    effort: "high",
  });
  const afterTurn2 = await eventually(async () => {
    const snap = await conversations.snapshot(admin, convId);
    return snap.conversation.activeRunId === null && snap.run?.id === turn2.runId && snap.run?.status === "complete"
      ? snap
      : false;
  });
  expect(afterTurn2.messages.filter((m) => m.role === "assistant").at(-1)?.text).toBe("Resumed turns=1 model=acme-pro");

  // 4. Mid-turn steering injects into the active turn and settles in the same run.
  const turn3 = await conversations.submit(admin, convId, {
    requestId: randomUUID(),
    text: "acme.steer",
    model: "acme-pro",
  });
  await eventually(async () => {
    const snap = await conversations.snapshot(admin, convId);
    return snap.run?.id === turn3.runId && snap.canSteer === true;
  });
  await conversations.steer(admin, convId, {
    requestId: randomUUID(),
    text: "focus on tests",
    expectedTurnId: turn3.runId,
  });
  const afterTurn3 = await eventually(async () => {
    const snap = await conversations.snapshot(admin, convId);
    return snap.conversation.activeRunId === null && snap.run?.id === turn3.runId && snap.run?.status === "complete"
      ? snap
      : false;
  });
  expect(afterTurn3.messages.filter((m) => m.role === "assistant").at(-1)?.text).toContain("Steered: focus on tests");

  // 5. Cancellation sends real session/cancel and settles the run as cancelled.
  const turn4 = await conversations.submit(admin, convId, {
    requestId: randomUUID(),
    text: "acme.cancel",
    model: "acme-pro",
  });
  await eventually(async () => {
    const snap = await conversations.snapshot(admin, convId);
    return (
      snap.run?.id === turn4.runId && snap.messages.some((m) => m.runId === turn4.runId && m.text.includes("Holding"))
    );
  });
  await conversations.cancel(admin, convId, turn4.runId);
  const afterTurn4 = await eventually(async () => {
    const snap = await conversations.snapshot(admin, convId);
    return snap.conversation.activeRunId === null && snap.run?.id === turn4.runId && snap.run?.status === "cancelled"
      ? snap
      : false;
  });
  expect(afterTurn4.run?.status).toBe("cancelled");
});

test("B1-01 / B1-02 / B1-N1: real HTTP /api/model-catalog?scope=creation uses bound descriptors, handles constructor kind without 503, and deeply freezes descriptors", async () => {
  // B1-N1: recursive deep freeze on nested permission labels, tuples, reasons, and creation.nativeImage.
  const claude = installedHarnessType("claude-code");
  expect(Object.isFrozen(claude)).toBe(true);
  expect(Object.isFrozen(claude.sources)).toBe(true);
  expect(Object.isFrozen(claude.presentation)).toBe(true);
  expect(Object.isFrozen(claude.presentation.permissions)).toBe(true);
  expect(Object.isFrozen(claude.presentation.permissions?.modeLabels)).toBe(true);
  expect(Object.isFrozen(claude.presentation.permissions?.modeLabels?.["always-approve"])).toBe(true);
  expect(Object.isFrozen(claude.presentation.permissions?.unavailableReasons)).toBe(true);
  expect(Reflect.set(claude.presentation.permissions!.modeLabels!["always-approve"]!, 0, "mutated")).toBe(false);

  const withNativeImage = parseHarnessProviderDescriptor(
    acmeManifest({
      data: {
        name: "Acme Image",
        protocol: "acp/1",
        sources: ["process"],
        presentation: { glyph: "compass" },
        creation: {
          text: true,
          applicationTools: true,
          imageUnderstanding: true,
          nativeImage: {
            tool: "acme:image",
            version: "1.0.0",
            orchestratorModel: "runtime-catalog",
            editing: false,
            evidence: "Fixture",
          },
          nativeVideo: false,
        },
      },
    }),
  )!;
  expect(Object.isFrozen(withNativeImage.creation)).toBe(true);
  expect(Object.isFrozen(withNativeImage.creation?.nativeImage)).toBe(true);
  expect(Reflect.set(withNativeImage.creation!.nativeImage!, "version", "9.9.9")).toBe(false);

  // Direct prototype-property kind lookup without explicit descriptor fails closed instead of throwing TypeError.
  const directConstructorRuntime: HarnessRuntimeView = {
    id: "constructor-rt",
    name: "Constructor",
    kind: "constructor",
    profileId: "constructor",
    enabled: true,
    creationEnabled: true,
    creationSupported: true,
    revision: 1,
    defaultModel: "m1",
    defaultEffort: null,
    access: "administrators",
    createdAt: 1000,
    updatedAt: 1000,
    deployment: "local",
    connectionSource: "process",
    status: "ready",
    isDefault: false,
    protocol: "acp/1",
    models: [{ id: "m1", name: "M1", efforts: [] }],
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
  };
  expect(await harnessCreationCapabilities(directConstructorRuntime)).toMatchObject({
    text: false,
    applicationTools: false,
    imageUnderstanding: false,
    nativeImage: false,
    nativeImageStatus: "unsupported",
  });

  // B1-01 & B1-02 over real HTTP /api/model-catalog?scope=creation with isolated SystemPluginCatalog -> assembleHarnessProfiles -> HarnessRegistry -> createApplicationCatalog -> applicationRuntimeRoutes.
  const root = await temporaryDir("panda-b1-http-");
  const catalog = new SystemPluginCatalog([
    acmeManifest({
      typeId: "acme-review",
      adapterId: "acme-review",
      order: 1,
      data: {
        name: "Acme Review",
        protocol: "acp/1",
        sources: ["process"],
        presentation: { glyph: "compass" },
        creation: {
          text: true,
          applicationTools: true,
          imageUnderstanding: true,
          nativeImage: null,
          nativeVideo: false,
        },
      },
    }),
    acmeManifest({
      typeId: "qwen-code",
      adapterId: "qwen-code",
      order: 2,
      data: {
        name: "Qwen Narrowed",
        protocol: "acp/1",
        sources: ["process"],
        presentation: { glyph: "messageSquare" },
        creation: {
          text: false,
          applicationTools: false,
          imageUnderstanding: false,
          nativeImage: null,
          nativeVideo: false,
        },
      },
    }),
    acmeManifest({
      typeId: "acme-no-image",
      adapterId: "acme-no-image",
      order: 3,
      data: {
        name: "Acme No Image",
        protocol: "acp/1",
        sources: ["process"],
        presentation: { glyph: "code" },
        creation: {
          text: true,
          applicationTools: true,
          imageUnderstanding: true,
          nativeImage: null,
          nativeVideo: false,
        },
      },
    }),
    acmeManifest({
      typeId: "constructor",
      adapterId: "constructor",
      order: 4,
      data: {
        name: "Constructor Boundary",
        protocol: "acp/1",
        sources: ["process"],
        presentation: { glyph: "plug" },
      },
    }),
  ]);

  const makeAgent = (imageInput: boolean, application: boolean): HarnessAgent => {
    const info: HarnessAgentInfo = {
      catalogPhase: "initialize",
      protocol: "acp/1",
      capabilities: {
        text: true,
        imageInput,
        permissionModes: application ? ["ask"] : ["ask", "full-access"],
        fileInput: false,
        tools: true,
        permissions: true,
        load: true,
        models: true,
        imageGeneration: "unknown",
      },
      models: [{ id: "model-1", name: "Model 1", isDefault: true, efforts: [] }],
      currentModel: "model-1",
      commands: [],
    };
    return {
      initialize: async () => info,
      create: async (cwd) => ({ id: "n1", cwd, info }),
      load: async (id, cwd) => ({ id, cwd, info }),
      prompt: async () => ({ stopReason: "complete" }),
      cancel: async () => {},
      respondPermission: async () => {},
      close: async () => {},
    };
  };

  const makeProvider = (kind: string, imageInput: boolean): HarnessProfileProvider => ({
    kind,
    register: (_ctx, descriptor) => ({
      initialProfiles: () => [
        {
          id: kind,
          name: descriptor?.name ?? kind,
          kind,
          deployment: "local",
          connectionSource: "process",
          applicationScopes: ["creation"],
          factory: {
            create: async (_runtime, scope) =>
              makeAgent(scope.application ? imageInput : !imageInput, !!scope.application),
          },
        },
      ],
    }),
  });

  const profiles = assembleHarnessProfiles(
    catalog,
    [
      makeProvider("acme-review", true),
      makeProvider("qwen-code", true),
      makeProvider("acme-no-image", false),
      makeProvider("constructor", true),
    ],
    { stateRoot: root, driver: {} as never, env: {} },
  );
  const metadata = new SQLiteHarnessMetadata(join(root, "harness.sqlite"));
  cleanups.push(() => metadata.close());
  const registry = new HarnessRegistry(metadata, profiles);
  await registry.initialize();
  const appCatalog = createApplicationCatalog({
    registry,
    principal: async () => admin,
    scratchRoot: join(root, "scratch"),
  });
  for (const id of ["acme-review", "qwen-code", "acme-no-image", "constructor"]) {
    if (id === "qwen-code") await appCatalog.discover(admin.owner, id, "creation");
    const conversation = await appCatalog.discover(admin.owner, id, true);
    const application = await appCatalog.discover(admin.owner, id, "creation");
    expect(application.capabilities?.imageInput).toBe(id !== "acme-no-image");
    expect(application.capabilities?.permissionModes).toEqual(["ask"]);
    expect(conversation.capabilities?.permissionModes).toEqual(["ask", "full-access"]);
    expect(conversation.capabilities?.imageInput).toBe(!application.capabilities?.imageInput);
    expect((await appCatalog.catalog(admin.owner, true)).runtimes.find((r) => r.id === id)?.capabilities).toEqual(
      conversation.capabilities,
    );
  }
  const port = {
    ...appCatalog,
    engine: () => {
      throw new Error("unused");
    },
  } as ApplicationRuntimePort;

  const dispatch = createRouter(applicationRuntimeRoutes(port, () => admin.owner));
  const server = createServer((req, res) => {
    void dispatch({ req, res, url: new URL(req.url!, "http://127.0.0.1") }).then((handled) => {
      if (!handled) res.writeHead(404).end();
    });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  cleanups.push(
    () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  );
  const { port: listenPort } = server.address() as AddressInfo;

  // Full creation catalog HTTP response succeeds with 200 (never 503 on "constructor") and uses active descriptors.
  const listRes = await fetch(`http://127.0.0.1:${listenPort}/api/model-catalog?scope=creation`);
  expect(listRes.status).toBe(200);
  const body = (await listRes.json()) as {
    profiles: Array<Record<string, unknown>>;
    runtimes: HarnessRuntimeView[];
  };
  // Server-only descriptor must never leak onto serialized profile or runtime views.
  for (const p of body.profiles) expect("descriptor" in p).toBe(false);
  for (const r of body.runtimes) expect("descriptor" in r).toBe(false);

  const byId = new Map(body.runtimes.map((r) => [r.id, r]));
  expect(byId.get("acme-review")?.creationCapabilities).toMatchObject({
    text: true,
    applicationTools: true,
    imageUnderstanding: true,
    nativeImage: false,
    nativeImageStatus: "unsupported",
  });
  // Active narrowed qwen-code descriptor overrides legacy creation-capabilities.json!
  expect(byId.get("qwen-code")?.creationCapabilities).toMatchObject({
    text: false,
    applicationTools: false,
    imageUnderstanding: false,
    nativeImage: false,
    nativeImageStatus: "unsupported",
  });
  // Native adapter lacking imageInput narrows descriptor's imageUnderstanding=true down to false.
  expect(byId.get("acme-no-image")?.creationCapabilities).toMatchObject({
    text: true,
    applicationTools: true,
    imageUnderstanding: false,
  });
  // Valid kind "constructor" without creation fails closed cleanly rather than hitting Object.prototype or causing 503.
  expect(byId.get("constructor")?.creationCapabilities).toMatchObject({
    text: false,
    applicationTools: false,
    imageUnderstanding: false,
    nativeImage: false,
    nativeImageStatus: "unsupported",
  });

  // Single-runtime discovery route also uses the active descriptor port.
  const singleRes = await fetch(
    `http://127.0.0.1:${listenPort}/api/model-catalog?scope=creation&runtimeId=acme-review`,
  );
  expect(singleRes.status).toBe(200);
  const singleBody = (await singleRes.json()) as { runtime: HarnessRuntimeView };
  expect(singleBody.runtime.creationCapabilities).toMatchObject({
    text: true,
    applicationTools: true,
    imageUnderstanding: true,
  });
});
