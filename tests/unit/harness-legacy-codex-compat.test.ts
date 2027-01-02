import { afterEach, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHarnessConversationRpc } from "../../src/client/harness/conversation-rpc.js";
import {
  conversationModelContext,
  defaultConversationRuntimeId,
  isManagedConversationControls,
  isManagedHarnessAvailable,
  isManagedModelSync,
  LEGACY_CODEX_RUNTIME_ID,
  legacySessionModelContext,
  selectConversationRuntime,
  shouldFallbackToLegacyStart,
} from "../../src/client/harness/legacy-codex-adapter.js";
import { HarnessPermissionPreferences } from "../../src/client/harness/permission-preferences.js";
import { BotStore } from "../../src/server/bots/store.js";
import { BotWorker } from "../../src/server/bots/worker.js";
import { queueChatEngineCleanup } from "../../src/server/bots/workspace/chat-lease.js";
import { BotChatService } from "../../src/server/bots/workspace/chat-service.js";
import { BotChatWorker } from "../../src/server/bots/workspace/chat-worker.js";
import { createCodexApplicationEngine } from "../../src/server/engines/application-tools/codex.js";
import type { CodexTransportFactory } from "../../src/server/engines/codex-transport.js";
import {
  appSessionKey,
  readApplicationSessionBinding,
  writeApplicationSessionBinding,
} from "../../src/server/harness/legacy-codex-compat.js";
import type { BotChatCleanup } from "../../src/server/bots/workspace/chat-records.js";
import {
  acknowledgeApplicationSessionDeletion,
  appSessionDeletedBindingKey,
  appSessionDeleteReceiptKey,
  forgetApplicationSession,
  readApplicationSessionDeleteReceipt,
} from "../../src/server/harness/session-cleanup.js";
import { applicationRuntimes } from "../../src/server/harness/application.js";
import type { HarnessAgent, HarnessAgentInfo } from "../../src/server/harness/ports.js";
import { assembleHarnessProfiles, harnessProfiles } from "../../src/server/harness/profiles.js";
import type { HarnessProfileProvider } from "../../src/server/harness/profile-provider.js";
import { HarnessRegistry } from "../../src/server/harness/registry.js";
import { runtimeAvailableTo } from "../../src/server/harness/registry-catalog.js";
import { SQLiteHarnessMetadata } from "../../src/server/harness/storage/sqlite.js";
import { SystemPluginCatalog } from "../../src/server/plugins/system-catalog.js";
import type { ApplicationVisibleEvent } from "../../src/shared/engine/application-tools.js";
import type { EngineDriver } from "../../src/shared/engine/contracts.js";
import type { HarnessCatalog, HarnessRuntimeView } from "../../src/shared/harness/contracts.js";

const cleanups: Array<() => Promise<unknown> | unknown> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function temporaryDir(prefix: string) {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  cleanups.push(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

const mockDriver = {
  subscribe: () => () => {},
  execute: async () => ({
    data: [
      {
        id: "gpt-legacy",
        model: "gpt-legacy",
        displayName: "GPT Legacy",
        isDefault: true,
        defaultReasoningEffort: "medium",
        supportedReasoningEfforts: [{ reasoningEffort: "medium" }, { reasoningEffort: "high" }],
      },
    ],
  }),
} as unknown as EngineDriver;

test("B2 server: default Codex compatibility adapter preserves session recovery, usage, and member application access while enforcing auth, abort, and secondary runtime isolation", async () => {
  const root = await temporaryDir("panda-b2-server-");
  const metadata = new SQLiteHarnessMetadata(join(root, "harness.sqlite"));
  cleanups.push(() => metadata.close());

  const profiles = harnessProfiles(root, mockDriver, {
    PATH: process.env.PATH,
    PANDA_FORCE_APP_SERVER_MODE: "isolated",
    PANDA_FORCE_HARNESS_PROFILES: "[]",
  });
  const registry = new HarnessRegistry(metadata, profiles);
  await registry.initialize();

  const alice = { owner: "alice", administrator: true };
  const bob = { owner: "bob", administrator: false };

  // Server-only applicationCompatible flag must never leak onto browser catalog payloads.
  const adminCatalog = await registry.catalog(alice);
  for (const profile of adminCatalog.profiles) expect("applicationCompatible" in profile).toBe(false);
  for (const runtime of adminCatalog.runtimes) expect("applicationCompatible" in runtime).toBe(false);

  // Create a secondary operator-owned runtime sharing profileId="codex" with administrators-only access.
  await registry.configure(alice, {
    id: "codex-ops",
    name: "Codex Ops",
    profileId: "codex",
    enabled: true,
    defaultModel: null,
    defaultEffort: null,
    access: "administrators",
  });

  // Non-admin bob sees default "codex" in application audience, never "codex-ops", and never in conversation audience.
  const bobAppCatalog = await registry.catalog(bob, "application");
  expect(bobAppCatalog.runtimes.map((r) => r.id)).toEqual(["codex"]);
  expect(bobAppCatalog.defaultRuntimeId).toBe("codex");
  expect((await registry.catalog(bob, "conversation")).runtimes).toEqual([]);
  await expect(registry.require(bob, "codex", "conversation")).rejects.toMatchObject({ code: "notFound" });
  await expect(registry.require(bob, "codex-ops", "application")).rejects.toMatchObject({ code: "notFound" });

  // Explicit applicationCompatible=false prevents member application bypass even if id === "codex".
  const defaultCodexRuntime = (await registry.catalog(alice)).runtimes.find((r) => r.id === "codex")!;
  expect(runtimeAvailableTo(defaultCodexRuntime, bob, "application", { applicationCompatible: false })).toBe(false);

  const forgotten: string[] = [];
  const runCalls: Array<{ sessionId?: string; model?: string; effort?: string }> = [];
  let revokedOwner = false;

  const port = applicationRuntimes({
    registry,
    scratchRoot: join(root, "scratch"),
    principal: async (owner) => {
      if (revokedOwner) throw Object.assign(new Error("forbidden"), { code: "forbidden" });
      return owner === "alice" ? alice : bob;
    },
    codex: (selection) => ({
      id: "codex",
      persistentSession: true,
      async forget(id) {
        forgotten.push(id);
      },
      async run(input, callbacks) {
        runCalls.push({ sessionId: input.sessionId, model: selection.model, effort: selection.effort });
        const scope = { sessionId: input.sessionId || "native-codex-1", runId: randomUUID() };
        await callbacks.session?.(scope.sessionId);
        await callbacks.started(scope);
        await callbacks.event?.({
          kind: "usage",
          usage: {
            total: { inputTokens: 400, outputTokens: 100, totalTokens: 500 },
            last: { inputTokens: 400, outputTokens: 100, totalTokens: 500 },
            modelContextWindow: 200_000,
          },
        });
        return { ...scope, status: "completed" };
      },
    }),
  });

  // 1. Explicit default Codex engine preserves id, persistentSession, native sessionId recovery, and visible usage events,
  // while rejecting unclaimed legacy session IDs before touching the provider.
  const codexEngine = port.engine("bob", { runtimeId: "codex" }, root, "bot-chat");
  expect(codexEngine.id).toBe("codex");
  expect(codexEngine.persistentSession).toBe(true);
  await expect(
    codexEngine.run(
      { prompt: "Unclaimed legacy thread", instructions: "Reply", tools: [], sessionId: "legacy-thread-42" },
      { signal: new AbortController().signal, started() {}, call: async () => ({ success: true, text: "ok" }) },
    ),
  ).rejects.toMatchObject({ code: "notFound" });
  expect(runCalls).toHaveLength(0);
  await codexEngine.claimLegacySession?.("legacy-thread-42");
  const events: ApplicationVisibleEvent[] = [];
  const result = await codexEngine.run(
    { prompt: "Resume legacy thread", instructions: "Reply", tools: [], sessionId: "legacy-thread-42" },
    {
      signal: new AbortController().signal,
      started() {},
      call: async () => ({ success: true, text: "ok" }),
      event: (ev) => {
        events.push(ev);
      },
    },
  );
  expect(result.status).toBe("completed");
  expect(result.sessionId).toBe("legacy-thread-42");
  expect(runCalls[0]).toEqual({ sessionId: "legacy-thread-42", model: "gpt-legacy", effort: "medium" });
  expect(events.some((ev) => ev.kind === "usage" && ev.usage.total?.totalTokens === 500)).toBe(true);

  // 2. Authorized member can forget on default Codex; revoked owner cannot bypass auth on forget().
  await codexEngine.forget?.("legacy-thread-42");
  expect(forgotten).toEqual(["legacy-thread-42"]);
  revokedOwner = true;
  await expect(codexEngine.forget?.("legacy-thread-99")).rejects.toMatchObject({ code: "forbidden" });
  expect(forgotten).toEqual(["legacy-thread-42"]);
  revokedOwner = false;

  // 3. Pre-aborted signal aborts before running legacy Codex engine.
  const aborted = new AbortController();
  aborted.abort(new Error("caller-aborted"));
  await expect(
    codexEngine.run(
      { prompt: "Should not run", instructions: "Reply", tools: [] },
      { signal: aborted.signal, started() {}, call: async () => ({ success: true, text: "ok" }) },
    ),
  ).rejects.toThrow("caller-aborted");
  expect(runCalls).toHaveLength(1);

  // 4. Non-Codex-only registry has no legacy default profile and resolves implicit defaults from filtered catalog runtimes.
  const altMeta = new SQLiteHarnessMetadata(join(root, "alt.sqlite"));
  cleanups.push(() => altMeta.close());
  const altRegistry = new HarnessRegistry(altMeta, [
    {
      id: "acme-only",
      name: "Acme Only",
      kind: "acme-acp",
      deployment: "local",
      applicationScopes: ["creation"],
      factory: { create: async () => ({}) as never },
    },
  ]);
  await altRegistry.initialize();
  expect(altRegistry.legacyDefaultApplicationRuntimeId()).toBeUndefined();
  expect(altRegistry.isLegacyApplicationProfile("acme-only")).toBe(false);
});

test("B2-01: implicit non-Codex application resolution matches filtered catalog default, skipping connector templates and chat-only profiles while preserving explicit selection", async () => {
  const root = await temporaryDir("panda-b2-01-");
  const alice = { owner: "alice", administrator: true };

  const makeAgent = (tag: string, promptLog: string[]): HarnessAgent => {
    const info: HarnessAgentInfo = {
      catalogPhase: "initialize",
      protocol: "acp/1",
      capabilities: {
        text: true,
        imageInput: false,
        fileInput: false,
        tools: true,
        permissions: true,
        permissionModes: ["ask", "always-approve"],
        load: true,
        models: true,
        imageGeneration: "unknown",
      },
      models: [{ id: "model-a", name: "Model A", isDefault: true, efforts: [] }],
      currentModel: "model-a",
      commands: [],
    };
    return {
      initialize: async () => info,
      create: async (cwd) => ({ id: `${tag}-session`, cwd, info }),
      load: async (id, cwd) => ({ id, cwd, info }),
      async prompt(_session, _input, emit) {
        promptLog.push(tag);
        await emit({ type: "text", text: `Executed on ${tag}` });
        return { stopReason: "complete" };
      },
      cancel: async () => {},
      respondPermission: async () => {},
      close: async () => {},
    };
  };

  // Scenario A: modelConnectorProtocol template precedes the actual runnable creation profile.
  const templatePrompts: string[] = [];
  const templateCatalog = new SystemPluginCatalog([
    {
      schemaVersion: 1,
      category: "harness",
      typeId: "acme-acp",
      revision: 1,
      adapterId: "acme-acp",
      order: 1,
      data: {
        name: "Acme ACP",
        protocol: "acp/1",
        sources: ["process"],
        modelConnectorProtocol: "chat-completions",
        presentation: { glyph: "compass" },
      },
    },
  ]);
  const templateProvider: HarnessProfileProvider = {
    kind: "acme-acp",
    register: () => ({
      initialProfiles: () => [
        {
          id: "acme-api-template",
          name: "Acme API Template",
          kind: "acme-acp",
          deployment: "local",
          connectionSource: "process",
          modelConnectorProtocol: "chat-completions",
          applicationScopes: ["creation"],
          factory: { create: async () => makeAgent("acme-api-template", templatePrompts) },
        },
        {
          id: "acme-ready",
          name: "Acme Ready",
          kind: "acme-acp",
          deployment: "local",
          connectionSource: "process",
          applicationScopes: ["creation"],
          factory: { create: async () => makeAgent("acme-ready", templatePrompts) },
        },
      ],
    }),
  };
  const metaA = new SQLiteHarnessMetadata(join(root, "scenario-a.sqlite"));
  cleanups.push(() => metaA.close());
  const regA = new HarnessRegistry(
    metaA,
    assembleHarnessProfiles(templateCatalog, [templateProvider], {
      stateRoot: root,
      driver: mockDriver,
      env: {},
    }),
  );
  await regA.initialize();
  const portA = applicationRuntimes({
    registry: regA,
    scratchRoot: join(root, "scratch-a"),
    principal: async () => alice,
    codex: () => {
      throw new Error("codex should not be invoked in non-Codex registry");
    },
  });

  const catA = await portA.catalog("alice", "creation");
  expect(catA.runtimes.map((r) => r.id)).toEqual(["acme-ready"]);
  expect(catA.defaultRuntimeId).toBe("acme-ready");
  expect(await portA.resolve("alice", {}, "creation")).toEqual({
    runtimeId: "acme-ready",
    model: "model-a",
    effort: "",
  });
  const runA = await portA
    .engine("alice", {}, root, "creation")
    .run(
      { prompt: "Run default", instructions: "Be brief", tools: [] },
      { signal: new AbortController().signal, started() {}, call: async () => ({ success: true, text: "ok" }) },
    );
  expect(runA.status).toBe("completed");
  expect(templatePrompts).toEqual(["acme-ready"]);
  // Explicit selection of the non-instantiated template must still fail with notFound, never silently reroute.
  await expect(portA.resolve("alice", { runtimeId: "acme-api-template" }, "creation")).rejects.toMatchObject({
    code: "notFound",
  });

  // Scenario B: conversationOnly chat-only profile precedes the creation-capable profile.
  const scopePrompts: string[] = [];
  const scopeCatalog = new SystemPluginCatalog([
    {
      schemaVersion: 1,
      category: "harness",
      typeId: "acme-scope",
      revision: 1,
      adapterId: "acme-scope",
      order: 1,
      data: {
        name: "Acme Scope",
        protocol: "acp/1",
        sources: ["process"],
        presentation: { glyph: "code" },
      },
    },
  ]);
  const scopeProvider: HarnessProfileProvider = {
    kind: "acme-scope",
    register: () => ({
      initialProfiles: () => [
        {
          id: "acme-chat-only",
          name: "Acme Chat Only",
          kind: "acme-scope",
          deployment: "local",
          connectionSource: "process",
          conversationOnly: true,
          factory: { create: async () => makeAgent("acme-chat-only", scopePrompts) },
        },
        {
          id: "acme-creation",
          name: "Acme Creation",
          kind: "acme-scope",
          deployment: "local",
          connectionSource: "process",
          applicationScopes: ["creation"],
          factory: { create: async () => makeAgent("acme-creation", scopePrompts) },
        },
      ],
    }),
  };
  const metaB = new SQLiteHarnessMetadata(join(root, "scenario-b.sqlite"));
  cleanups.push(() => metaB.close());
  const regB = new HarnessRegistry(
    metaB,
    assembleHarnessProfiles(scopeCatalog, [scopeProvider], {
      stateRoot: root,
      driver: mockDriver,
      env: {},
    }),
  );
  await regB.initialize();
  const portB = applicationRuntimes({
    registry: regB,
    scratchRoot: join(root, "scratch-b"),
    principal: async () => alice,
    codex: () => {
      throw new Error("codex should not be invoked in non-Codex registry");
    },
  });

  const catB = await portB.catalog("alice", "creation");
  expect(catB.runtimes.map((r) => r.id)).toEqual(["acme-creation"]);
  expect(catB.defaultRuntimeId).toBe("acme-creation");
  expect(await portB.resolve("alice", {}, "creation")).toEqual({
    runtimeId: "acme-creation",
    model: "model-a",
    effort: "",
  });
  const runB = await portB
    .engine("alice", {}, root, "creation")
    .run(
      { prompt: "Run default creation", instructions: "Be brief", tools: [] },
      { signal: new AbortController().signal, started() {}, call: async () => ({ success: true, text: "ok" }) },
    );
  expect(runB.status).toBe("completed");
  expect(scopePrompts).toEqual(["acme-creation"]);
  // Explicit selection of the chat-only runtime must still fail with capabilityUnavailable, never silently reroute.
  await expect(portB.resolve("alice", { runtimeId: "acme-chat-only" }, "creation")).rejects.toMatchObject({
    code: "capabilityUnavailable",
  });
  await expect(
    portB
      .engine("alice", { runtimeId: "acme-chat-only" }, root, "creation")
      .run(
        { prompt: "Should fail", instructions: "Be brief", tools: [] },
        { signal: new AbortController().signal, started() {}, call: async () => ({ success: true, text: "ok" }) },
      ),
  ).rejects.toMatchObject({ code: "capabilityUnavailable" });
});

test("B2-R2-01 & B2-R2-02: mixed Codex + other runtime honors Codex creationEnabled=false for run/forget, keeps session cleanup bound to original runtime, and skips disabled Codex on unscoped resolve", async () => {
  const root = await temporaryDir("panda-b2-r2-");
  const alice = { owner: "alice", administrator: true };
  const bob = { owner: "bob", administrator: false };

  const codexRuns: string[] = [];
  const codexForgets: string[] = [];
  const sampleRuns: string[] = [];
  const sampleForgets: string[] = [];

  const sampleInfo: HarnessAgentInfo = {
    catalogPhase: "initialize",
    protocol: "acp/1",
    capabilities: {
      text: true,
      imageInput: false,
      fileInput: false,
      tools: true,
      permissions: true,
      permissionModes: ["ask", "always-approve"],
      load: true,
      models: true,
      imageGeneration: "unknown",
    },
    models: [{ id: "sample-model", name: "Sample Model", isDefault: true, efforts: [] }],
    currentModel: "sample-model",
    commands: [],
  };

  const baseProfiles = harnessProfiles(root, mockDriver, {
    PATH: process.env.PATH,
    PANDA_FORCE_APP_SERVER_MODE: "isolated",
    PANDA_FORCE_HARNESS_PROFILES: "[]",
  });
  const sampleProfile = {
    id: "sample-ready",
    name: "Sample Ready",
    kind: "acme-acp",
    deployment: "local" as const,
    connectionSource: "process" as const,
    applicationScopes: ["creation", "bots"] as const,
    applicationEngine: () => ({
      id: "sample-ready",
      persistentSession: true,
      async forget(id: string) {
        sampleForgets.push(id);
      },
      async run(
        input: { sessionId?: string },
        callbacks: {
          session?(id: string): void | Promise<void>;
          started(scope: { sessionId: string; runId: string }): void | Promise<void>;
        },
      ) {
        const sessionId = input.sessionId || "sample-sess-1";
        sampleRuns.push(sessionId);
        const scope = { sessionId, runId: randomUUID() };
        await callbacks.session?.(sessionId);
        await callbacks.started(scope);
        return { ...scope, status: "completed" as const };
      },
    }),
    factory: {
      create: async (): Promise<HarnessAgent> => ({
        initialize: async () => sampleInfo,
        create: async (cwd) => ({ id: "sample-native", cwd, info: sampleInfo }),
        load: async (id, cwd) => ({ id, cwd, info: sampleInfo }),
        prompt: async () => ({ stopReason: "complete" }),
        cancel: async () => {},
        respondPermission: async () => {},
        close: async () => {},
      }),
    },
  };

  const metadata = new SQLiteHarnessMetadata(join(root, "mixed.sqlite"));
  cleanups.push(() => metadata.close());
  const registry = new HarnessRegistry(metadata, [...baseProfiles, sampleProfile]);
  await registry.initialize();

  const port = applicationRuntimes({
    registry,
    scratchRoot: join(root, "scratch"),
    principal: async (owner) => (owner === "alice" ? alice : bob),
    codex: () => ({
      id: "codex",
      persistentSession: true,
      async forget(id) {
        codexForgets.push(id);
      },
      async run(input, callbacks) {
        const sessionId = input.sessionId || "codex-sess-1";
        codexRuns.push(sessionId);
        const scope = { sessionId, runId: randomUUID() };
        await callbacks.session?.(sessionId);
        await callbacks.started(scope);
        return { ...scope, status: "completed" };
      },
    }),
  });

  // B2-R2-01: Disable Codex creation while keeping Codex enabled; creation catalog, resolve, empty-selection run AND forget must all use sample-ready (never Codex).
  const initialCodex = (await registry.catalog(alice)).runtimes.find((r) => r.id === "codex")!;
  await registry.configure(alice, { ...initialCodex, creationEnabled: false });

  const creationCat = await port.catalog("alice", "creation");
  expect(creationCat.runtimes.map((r) => r.id)).toEqual(["sample-ready"]);
  expect(creationCat.defaultRuntimeId).toBe("sample-ready");
  expect(await port.resolve("alice", {}, "creation")).toEqual({
    runtimeId: "sample-ready",
    model: "sample-model",
    effort: "",
  });

  const implicitCreation = port.engine("alice", {}, root, "creation");
  expect(implicitCreation.id).toBe("harness-default");
  expect(implicitCreation.persistentSession).toBe(false);
  const runResult = await implicitCreation.run(
    { prompt: "Create doc", instructions: "Create", tools: [], persistent: true },
    { signal: new AbortController().signal, started() {}, call: async () => ({ success: true, text: "ok" }) },
  );
  expect(runResult.status).toBe("completed");
  expect(sampleRuns).toEqual(["sample-sess-1"]);
  expect(codexRuns).toEqual([]);

  // Re-enable Codex creation AFTER the session was created on sample-ready: forget() must still clean up on original bound sample-ready, NOT guess Codex!
  const updatedCodex = (await registry.catalog(alice)).runtimes.find((r) => r.id === "codex")!;
  await registry.configure(alice, { ...updatedCodex, creationEnabled: true });
  await implicitCreation.forget?.("sample-sess-1");
  expect(sampleForgets).toEqual(["sample-sess-1"]);
  expect(codexForgets).toEqual([]);

  // B2-R2-02: Set sample-ready as global default, then disable Codex completely via setEnabled(false).
  const sampleRt = (await registry.catalog(alice)).runtimes.find((r) => r.id === "sample-ready")!;
  await registry.configure(alice, { ...sampleRt, makeDefault: true });
  const codexBeforeDisable = (await registry.catalog(alice)).runtimes.find((r) => r.id === "codex")!;
  await registry.setEnabled(alice, "codex", codexBeforeDisable.revision, false);

  // Admin unscoped application catalog retains disabled codex for management display, but picks enabled sample-ready as default.
  const unscopedAdminCat = await port.catalog("alice");
  expect(unscopedAdminCat.runtimes.some((r) => r.id === "codex" && !r.enabled)).toBe(true);
  expect(unscopedAdminCat.defaultRuntimeId).toBe("sample-ready");

  // Unscoped implicit resolve (editorial path) succeeds on sample-ready instead of returning 404 for disabled codex.
  expect(await port.resolve("alice", {})).toEqual({
    runtimeId: "sample-ready",
    model: "sample-model",
    effort: "",
  });
  const editorialRun = await port
    .engine("alice", {}, root, "editorial")
    .run(
      { prompt: "Proofread", instructions: "Edit", tools: [] },
      { signal: new AbortController().signal, started() {}, call: async () => ({ success: true, text: "ok" }) },
    );
  expect(editorialRun.status).toBe("completed");
  expect(sampleRuns).toHaveLength(2);
  expect(codexRuns).toEqual([]);

  // Explicit selection of disabled codex still fails closed with notFound.
  await expect(port.resolve("alice", { runtimeId: "codex" })).rejects.toMatchObject({ code: "notFound" });

  // Non-admin bob has no eligible enabled runtimes when codex is disabled and sample-ready is administrators-only -> clean notFound.
  expect((await port.catalog("bob")).runtimes).toEqual([]);
  await expect(port.resolve("bob", {})).rejects.toMatchObject({ code: "notFound" });
});

test("B2-R3-01: durable session bindings survive default switches, engine recreation, SQLite reopen, resume and cleanup while failing closed on unknown/revoked/conflicting sessions", async () => {
  const root = await temporaryDir("panda-b2-r3-01-");
  const dbPath = join(root, "durable-sessions.sqlite");
  const alice = { owner: "alice", administrator: true };
  const bob = { owner: "bob", administrator: false };

  let sampleCounter = 0;
  let codexCounter = 0;
  const sampleRuns: Array<{ sessionId?: string; assigned: string }> = [];
  const sampleForgets: string[] = [];
  const codexRuns: Array<{ sessionId?: string; assigned: string }> = [];
  const codexForgets: string[] = [];

  const sampleInfo: HarnessAgentInfo = {
    catalogPhase: "initialize",
    protocol: "acp/1",
    capabilities: {
      text: true,
      imageInput: false,
      fileInput: false,
      tools: true,
      permissions: true,
      permissionModes: ["ask", "always-approve"],
      load: true,
      models: true,
      imageGeneration: "unknown",
    },
    models: [{ id: "sample-model", name: "Sample Model", isDefault: true, efforts: [] }],
    currentModel: "sample-model",
    commands: [],
  };

  const openStack = async () => {
    const baseProfiles = harnessProfiles(root, mockDriver, {
      PATH: process.env.PATH,
      PANDA_FORCE_APP_SERVER_MODE: "isolated",
      PANDA_FORCE_HARNESS_PROFILES: "[]",
    });
    const sampleProfile = {
      id: "sample-ready",
      name: "Sample Ready",
      kind: "acme-acp",
      deployment: "local" as const,
      connectionSource: "process" as const,
      applicationScopes: ["creation", "bots"] as const,
      applicationEngine: () => ({
        id: "sample-ready",
        persistentSession: true,
        async forget(id: string) {
          sampleForgets.push(id);
        },
        async run(
          input: { sessionId?: string },
          callbacks: {
            session?(id: string): void | Promise<void>;
            started(scope: { sessionId: string; runId: string }): void | Promise<void>;
          },
        ) {
          const assigned = input.sessionId || `sample-s${++sampleCounter}`;
          sampleRuns.push({ sessionId: input.sessionId, assigned });
          const scope = { sessionId: assigned, runId: randomUUID() };
          await callbacks.session?.(assigned);
          await callbacks.started(scope);
          return { ...scope, status: "completed" as const };
        },
      }),
      factory: {
        create: async (): Promise<HarnessAgent> => ({
          initialize: async () => sampleInfo,
          create: async (cwd) => ({ id: "sample-native", cwd, info: sampleInfo }),
          load: async (id, cwd) => ({ id, cwd, info: sampleInfo }),
          prompt: async () => ({ stopReason: "complete" }),
          cancel: async () => {},
          respondPermission: async () => {},
          close: async () => {},
        }),
      },
    };
    const metadata = new SQLiteHarnessMetadata(dbPath);
    const registry = new HarnessRegistry(metadata, [...baseProfiles, sampleProfile]);
    await registry.initialize();
    const port = applicationRuntimes({
      registry,
      scratchRoot: join(root, "scratch"),
      principal: async (owner) => (owner === "alice" ? alice : bob),
      codex: () => ({
        id: "codex",
        persistentSession: true,
        async forget(id) {
          codexForgets.push(id);
        },
        async run(input, callbacks) {
          const assigned = input.sessionId || `codex-s${++codexCounter}`;
          codexRuns.push({ sessionId: input.sessionId, assigned });
          const scope = { sessionId: assigned, runId: randomUUID() };
          await callbacks.session?.(assigned);
          await callbacks.started(scope);
          return { ...scope, status: "completed" };
        },
      }),
    });
    return { metadata, registry, port };
  };

  let stack = await openStack();
  let closedFirst = false;
  cleanups.push(() => {
    if (!closedFirst) stack.metadata.close();
  });

  // Disable Codex creation so 5 creation sessions are started via empty selection on sample-ready.
  const initialCodex = (await stack.registry.catalog(alice)).runtimes.find((r) => r.id === "codex")!;
  await stack.registry.configure(alice, { ...initialCodex, creationEnabled: false });

  const originalEngine = stack.port.engine("alice", {}, root, "creation");
  const sessionIds: string[] = [];
  for (let i = 0; i < 5; i++) {
    const res = await originalEngine.run(
      { prompt: `Create ${i + 1}`, instructions: "Create", tools: [], persistent: true },
      { signal: new AbortController().signal, started() {}, call: async () => ({ success: true, text: "ok" }) },
    );
    expect(res.status).toBe("completed");
    sessionIds.push(res.sessionId);
  }
  expect(sessionIds).toEqual(["sample-s1", "sample-s2", "sample-s3", "sample-s4", "sample-s5"]);
  expect(codexRuns).toEqual([]);

  // Re-enable Codex creation so default flips back to Codex.
  const codexAgain = (await stack.registry.catalog(alice)).runtimes.find((r) => r.id === "codex")!;
  await stack.registry.configure(alice, { ...codexAgain, creationEnabled: true });
  expect((await stack.port.catalog("alice", "creation")).defaultRuntimeId).toBe("codex");

  // 1. Original engine forgets first session -> sample-ready (not Codex).
  await originalEngine.forget?.("sample-s1");
  expect(sampleForgets).toEqual(["sample-s1"]);
  expect(codexForgets).toEqual([]);

  // 2. Newly created empty-selection engine forgets second session -> sample-ready (not Codex).
  const recreatedEngine = stack.port.engine("alice", {}, root, "creation");
  await recreatedEngine.forget?.("sample-s2");
  expect(sampleForgets).toEqual(["sample-s1", "sample-s2"]);
  expect(codexForgets).toEqual([]);

  // 3. Original engine resumes fourth session -> sample-ready receives sample-s4 (Codex never called).
  const resumedOnOriginal = await originalEngine.run(
    { sessionId: "sample-s4", prompt: "Continue", instructions: "Create", tools: [] },
    { signal: new AbortController().signal, started() {}, call: async () => ({ success: true, text: "ok" }) },
  );
  expect(resumedOnOriginal.sessionId).toBe("sample-s4");
  expect(sampleRuns.at(-1)).toEqual({ sessionId: "sample-s4", assigned: "sample-s4" });
  expect(codexRuns).toEqual([]);

  // 4. Close and reopen SQLite, rebuild registry and application port -> empty-selection engine still routes resume & forget to sample-ready.
  stack.metadata.close();
  closedFirst = true;
  stack = await openStack();
  cleanups.push(() => stack.metadata.close());

  const reopenedEngine = stack.port.engine("alice", {}, root, "creation");
  const resumedAfterReopen = await reopenedEngine.run(
    { sessionId: "sample-s3", prompt: "Continue after restart", instructions: "Create", tools: [] },
    { signal: new AbortController().signal, started() {}, call: async () => ({ success: true, text: "ok" }) },
  );
  expect(resumedAfterReopen.sessionId).toBe("sample-s3");
  expect(sampleRuns.at(-1)).toEqual({ sessionId: "sample-s3", assigned: "sample-s3" });
  expect(codexRuns).toEqual([]);

  await reopenedEngine.forget?.("sample-s3");
  expect(sampleForgets).toEqual(["sample-s1", "sample-s2", "sample-s3"]);
  expect(codexForgets).toEqual([]);
  // Second forget on deleted binding fails closed with notFound and zero provider calls.
  await expect(reopenedEngine.forget?.("sample-s3")).rejects.toMatchObject({ code: "notFound" });
  expect(sampleForgets).toEqual(["sample-s1", "sample-s2", "sample-s3"]);
  expect(codexForgets).toEqual([]);

  // 5. Explicit selection control: explicit sample-ready forgets sample-s4 cleanly.
  await stack.port.engine("alice", { runtimeId: "sample-ready" }, root, "creation").forget?.("sample-s4");
  expect(sampleForgets).toEqual(["sample-s1", "sample-s2", "sample-s3", "sample-s4"]);
  expect(codexForgets).toEqual([]);

  // 6. Fail closed on unknown session IDs, cross-runtime conflict, cross-scope conflict, cross-owner, and ephemeral app- sessions (zero provider calls).
  const runsBeforeRejects = sampleRuns.length;
  const forgetsBeforeRejects = sampleForgets.length;
  await expect(
    reopenedEngine.run(
      { sessionId: "unknown-session-id", prompt: "Should fail", instructions: "Create", tools: [] },
      { signal: new AbortController().signal, started() {}, call: async () => ({ success: true, text: "ok" }) },
    ),
  ).rejects.toMatchObject({ code: "notFound" });
  await expect(reopenedEngine.forget?.("unknown-session-id")).rejects.toMatchObject({ code: "notFound" });

  // Explicit Codex cannot hijack or forget a session durably bound to sample-ready.
  const explicitCodex = stack.port.engine("alice", { runtimeId: "codex" }, root, "creation");
  await expect(
    explicitCodex.run(
      { sessionId: "sample-s5", prompt: "Wrong runtime", instructions: "Create", tools: [] },
      { signal: new AbortController().signal, started() {}, call: async () => ({ success: true, text: "ok" }) },
    ),
  ).rejects.toMatchObject({ code: "conflict" });
  await expect(explicitCodex.forget?.("sample-s5")).rejects.toMatchObject({ code: "conflict" });

  // Wrong scope ("bots" vs "creation") and wrong owner ("bob" vs "alice") fail closed.
  const botsEngine = stack.port.engine("alice", {}, root, "bots");
  await expect(botsEngine.forget?.("sample-s5")).rejects.toMatchObject({ code: "conflict" });
  await expect(
    botsEngine.run(
      { sessionId: "sample-s5", prompt: "Wrong scope", instructions: "Bot", tools: [] },
      { signal: new AbortController().signal, started() {}, call: async () => ({ success: true, text: "ok" }) },
    ),
  ).rejects.toMatchObject({ code: "conflict" });
  const bobEngine = stack.port.engine("bob", {}, root, "creation");
  await expect(bobEngine.forget?.("sample-s5")).rejects.toMatchObject({ code: "notFound" });

  // Ephemeral native app- session IDs are no-op on forget and fail closed on resume with zero provider calls.
  await reopenedEngine.forget?.("app-ephemeral-1");
  await expect(
    reopenedEngine.run(
      { sessionId: "app-ephemeral-1", prompt: "Cannot resume ephemeral", instructions: "Create", tools: [] },
      { signal: new AbortController().signal, started() {}, call: async () => ({ success: true, text: "ok" }) },
    ),
  ).rejects.toMatchObject({ code: "notFound" });

  // Revoking scope or disabling the bound runtime fails closed with zero provider calls (never falls back to Codex).
  const sampleRt = (await stack.registry.catalog(alice)).runtimes.find((r) => r.id === "sample-ready")!;
  await stack.registry.configure(alice, { ...sampleRt, creationEnabled: false });
  await expect(reopenedEngine.forget?.("sample-s5")).rejects.toMatchObject({ code: "capabilityUnavailable" });
  await expect(
    reopenedEngine.run(
      { sessionId: "sample-s5", prompt: "Scope disabled", instructions: "Create", tools: [] },
      { signal: new AbortController().signal, started() {}, call: async () => ({ success: true, text: "ok" }) },
    ),
  ).rejects.toMatchObject({ code: "capabilityUnavailable" });

  const sampleRt2 = (await stack.registry.catalog(alice)).runtimes.find((r) => r.id === "sample-ready")!;
  await stack.registry.setEnabled(alice, "sample-ready", sampleRt2.revision, false);
  await expect(reopenedEngine.forget?.("sample-s5")).rejects.toMatchObject({ code: "notFound" });

  expect(sampleRuns).toHaveLength(runsBeforeRejects);
  expect(sampleForgets).toHaveLength(forgetsBeforeRejects);
  expect(codexRuns).toEqual([]);
  expect(codexForgets).toEqual([]);
});

async function createBotR3Harness(prefix: string) {
  const root = await temporaryDir(prefix);
  const alice = { owner: "alice", administrator: true };

  let codexCounter = 0;
  let sampleCounter = 0;
  const codexCalls: Array<{ inputSessionId?: string; assignedSessionId: string }> = [];
  const sampleCalls: Array<{ inputSessionId?: string; assignedSessionId: string }> = [];

  const sampleInfo: HarnessAgentInfo = {
    catalogPhase: "initialize",
    protocol: "acp/1",
    capabilities: {
      text: true,
      imageInput: false,
      fileInput: false,
      tools: true,
      permissions: true,
      permissionModes: ["ask", "always-approve"],
      load: true,
      models: true,
      imageGeneration: "unknown",
    },
    models: [{ id: "sample-model", name: "Sample Model", isDefault: true, efforts: [] }],
    currentModel: "sample-model",
    commands: [],
  };

  const runDecisionStub =
    (
      provider: "codex" | "sample-ready",
      calls: Array<{ inputSessionId?: string; assignedSessionId: string }>,
      nextId: () => string,
    ) =>
    async (
      input: { prompt: string; sessionId?: string },
      callbacks: {
        session?(id: string): void | Promise<void>;
        started(scope: { sessionId: string; runId: string }): void | Promise<void>;
        call(call: {
          sessionId: string;
          runId: string;
          callId: string;
          name: string;
          arguments: Record<string, unknown>;
        }): Promise<unknown>;
      },
    ) => {
      const assignedSessionId = input.sessionId || nextId();
      calls.push({ inputSessionId: input.sessionId, assignedSessionId });
      const scope = { sessionId: assignedSessionId, runId: randomUUID() };
      const parsed = JSON.parse(input.prompt) as { taskId: string };
      await callbacks.session?.(assignedSessionId);
      await callbacks.started(scope);
      await callbacks.call({
        ...scope,
        callId: randomUUID(),
        name: "panda_bot_decide",
        arguments: { taskId: parsed.taskId, decision: "complete", reason: `Handled by ${provider}` },
      });
      return { ...scope, status: "completed" as const };
    };

  const baseProfiles = harnessProfiles(root, mockDriver, {
    PATH: process.env.PATH,
    PANDA_FORCE_APP_SERVER_MODE: "isolated",
    PANDA_FORCE_HARNESS_PROFILES: "[]",
  });
  const sampleProfile = {
    id: "sample-ready",
    name: "Sample Ready",
    kind: "acme-acp",
    deployment: "local" as const,
    connectionSource: "process" as const,
    applicationScopes: ["creation", "bots"] as const,
    applicationEngine: () => ({
      id: "sample-ready",
      persistentSession: true,
      forget: async () => {},
      run: runDecisionStub("sample-ready", sampleCalls, () => `sample-bot-${++sampleCounter}`),
    }),
    factory: {
      create: async (): Promise<HarnessAgent> => ({
        initialize: async () => sampleInfo,
        create: async (cwd) => ({ id: "sample-native", cwd, info: sampleInfo }),
        load: async (id, cwd) => ({ id, cwd, info: sampleInfo }),
        prompt: async () => ({ stopReason: "complete" }),
        cancel: async () => {},
        respondPermission: async () => {},
        close: async () => {},
      }),
    },
  };

  const metadata = new SQLiteHarnessMetadata(join(root, "bots-harness.sqlite"));
  cleanups.push(() => metadata.close());
  const registry = new HarnessRegistry(metadata, [...baseProfiles, sampleProfile]);
  await registry.initialize();

  const port = applicationRuntimes({
    registry,
    scratchRoot: join(root, "scratch"),
    principal: async () => alice,
    codex: () => ({
      id: "codex",
      persistentSession: true,
      forget: async () => {},
      run: runDecisionStub("codex", codexCalls, () => `codex-bot-${++codexCounter}`),
    }),
  });

  const store = new BotStore(":memory:");
  let stopped = false;
  cleanups.push(() => store.close());
  const worker = new BotWorker(store, (bot) => port.engine(bot.owner, bot, root, "bots"), join(root, "bot-scratch"));
  cleanups.push(async () => {
    stopped = true;
    await worker.close();
  });

  const waitTask = async (taskId: string) => {
    await worker.tick();
    for (let i = 0; i < 200; i++) {
      if (stopped) throw new Error("Bot harness closed during wait");
      const current = store.task("alice", taskId);
      if (current.status === "completed" || current.status === "review") return current;
      await Bun.sleep(10);
    }
    throw new Error(`Bot task ${taskId} did not finish`);
  };

  return { root, alice, registry, store, waitTask, codexCalls, sampleCalls };
}

test("B2-R3-02a: real BotStore and BotWorker preserve legacy Codex sessions when runtimeId is omitted or explicit", async () => {
  const { store, waitTask, codexCalls, sampleCalls } = await createBotR3Harness("panda-b2-r3-02a-");

  // Row 1: Legacy Bot omitting runtimeId with an existing Codex session -> claims & resumes existing Codex session.
  const legacyBot = store.createBot("alice", { name: "Legacy Bot", code: "legacy-bot" });
  expect(legacyBot.runtimeId).toBeUndefined();
  store.setSession("alice", legacyBot.id, "codex-existing-legacy");
  const task1 = store.submit(
    store.bot("alice", legacyBot.id),
    { externalTaskId: "ext-1", instructions: "Decide", input: { text: "Row 1", images: [] } },
    "row-1",
  ).task;
  const done1 = await waitTask(task1.id);
  expect(done1.status).toBe("completed");
  expect(done1.sessionId).toBe("codex-existing-legacy");
  expect(done1.sessionRuntimeId).toBe("codex");
  expect(store.bot("alice", legacyBot.id).sessionRuntimeId).toBe("codex");
  expect(codexCalls).toEqual([{ inputSessionId: "codex-existing-legacy", assignedSessionId: "codex-existing-legacy" }]);
  expect(sampleCalls).toEqual([]);

  // Row 2: Explicit runtimeId="codex" control -> claims & resumes existing Codex session.
  const explicitBot = store.createBot("alice", { name: "Explicit Bot", code: "explicit-bot", runtimeId: "codex" });
  store.setSession("alice", explicitBot.id, "codex-existing-explicit", "codex");
  const task2 = store.submit(
    store.bot("alice", explicitBot.id),
    { externalTaskId: "ext-2", instructions: "Decide", input: { text: "Row 2", images: [] } },
    "row-2",
  ).task;
  const done2 = await waitTask(task2.id);
  expect(done2.status).toBe("completed");
  expect(done2.sessionId).toBe("codex-existing-explicit");
  expect(done2.sessionRuntimeId).toBe("codex");
  expect(codexCalls.at(-1)).toEqual({
    inputSessionId: "codex-existing-explicit",
    assignedSessionId: "codex-existing-explicit",
  });
});

test("B2-R3-02b: real BotStore and BotWorker attribute alternative runtimes, reject disabled explicit Codex, and switch back cleanly", async () => {
  const { alice, registry, store, waitTask, codexCalls, sampleCalls } = await createBotR3Harness("panda-b2-r3-02b-");

  const explicitBot = store.createBot("alice", { name: "Explicit Bot", code: "explicit-bot", runtimeId: "codex" });
  const codexRt = (await registry.catalog(alice)).runtimes.find((r) => r.id === "codex")!;
  await registry.configure(alice, { ...codexRt, botEnabled: false });

  // Row 3: Legacy Bot omitting runtimeId with an existing Codex session, after Codex botEnabled=false ->
  // runs on sample-ready with a fresh session and records sessionRuntimeId="sample-ready".
  const fallbackBot = store.createBot("alice", { name: "Fallback Bot", code: "fallback-bot" });
  store.setSession("alice", fallbackBot.id, "codex-old-session");
  const task3 = store.submit(
    store.bot("alice", fallbackBot.id),
    { externalTaskId: "ext-3", instructions: "Decide", input: { text: "Row 3", images: [] } },
    "row-3",
  ).task;
  const done3 = await waitTask(task3.id);
  expect(done3.status).toBe("completed");
  expect(done3.sessionId).toBe("sample-bot-1");
  expect(done3.sessionRuntimeId).toBe("sample-ready");
  expect(store.bot("alice", fallbackBot.id).sessionId).toBe("sample-bot-1");
  expect(store.bot("alice", fallbackBot.id).sessionRuntimeId).toBe("sample-ready");
  expect(sampleCalls).toEqual([{ inputSessionId: undefined, assignedSessionId: "sample-bot-1" }]);
  expect(codexCalls).toEqual([]);

  // Subsequent task on fallbackBot while sample-ready remains default -> resumes sample-bot-1 on sample-ready.
  const task4 = store.submit(
    store.bot("alice", fallbackBot.id),
    { externalTaskId: "ext-4", instructions: "Decide", input: { text: "Row 3 follow-up", images: [] } },
    "row-4",
  ).task;
  const done4 = await waitTask(task4.id);
  expect(done4.status).toBe("completed");
  expect(done4.sessionId).toBe("sample-bot-1");
  expect(done4.sessionRuntimeId).toBe("sample-ready");
  expect(sampleCalls.at(-1)).toEqual({ inputSessionId: "sample-bot-1", assignedSessionId: "sample-bot-1" });

  // Explicit Codex Bot while Codex botEnabled=false fails closed (review/execution failure) with zero provider calls.
  const taskBlocked = store.submit(
    store.bot("alice", explicitBot.id),
    { externalTaskId: "ext-blocked", instructions: "Decide", input: { text: "Blocked explicit codex", images: [] } },
    "row-blocked",
  ).task;
  const doneBlocked = await waitTask(taskBlocked.id);
  expect(doneBlocked.status).toBe("review");
  expect(doneBlocked.failure).toBe("execution");
  expect(codexCalls).toEqual([]);
  expect(sampleCalls).toHaveLength(2);

  // Re-enabling Codex bots switches fallbackBot cleanly back to Codex without passing sample-ready's session ID.
  const codexRt2 = (await registry.catalog(alice)).runtimes.find((r) => r.id === "codex")!;
  await registry.configure(alice, { ...codexRt2, botEnabled: true });
  const task5 = store.submit(
    store.bot("alice", fallbackBot.id),
    { externalTaskId: "ext-5", instructions: "Decide", input: { text: "Switch back to codex", images: [] } },
    "row-5",
  ).task;
  const done5 = await waitTask(task5.id);
  expect(done5.status).toBe("completed");
  expect(done5.sessionId).toBe("codex-bot-1");
  expect(done5.sessionRuntimeId).toBe("codex");
  expect(store.bot("alice", fallbackBot.id).sessionRuntimeId).toBe("codex");
  expect(codexCalls).toEqual([{ inputSessionId: undefined, assignedSessionId: "codex-bot-1" }]);
});

test("B2-R4-01 & B2-R4-02: explicit selection rejects unclaimed sessions and unscoped purpose mismatches, and duplicate local IDs preserve the first binding across reopen", async () => {
  const root = await temporaryDir("panda-b2-r4-01-02-");
  const dbPath = join(root, "bindings-r4.sqlite");
  const alice = { owner: "alice", administrator: true };
  const sampleRuns: string[] = [];
  const sampleForgets: string[] = [];
  const codexRuns: string[] = [];
  const codexForgets: string[] = [];

  const sampleInfo: HarnessAgentInfo = {
    catalogPhase: "initialize",
    protocol: "acp/1",
    capabilities: {
      text: true,
      imageInput: false,
      fileInput: false,
      tools: true,
      permissions: true,
      permissionModes: ["ask", "always-approve"],
      load: true,
      models: true,
      imageGeneration: "unknown",
    },
    models: [{ id: "sample-model", name: "Sample Model", isDefault: true, efforts: [] }],
    currentModel: "sample-model",
    commands: [],
  };

  const openStack = async () => {
    const baseProfiles = harnessProfiles(root, mockDriver, {
      PATH: process.env.PATH,
      PANDA_FORCE_APP_SERVER_MODE: "isolated",
      PANDA_FORCE_HARNESS_PROFILES: "[]",
    });
    const sampleProfile = {
      id: "sample-ready",
      name: "Sample Ready",
      kind: "acme-acp",
      deployment: "local" as const,
      connectionSource: "process" as const,
      applicationScopes: ["creation", "bots"] as const,
      applicationEngine: () => ({
        id: "sample-ready",
        persistentSession: true,
        async forget(id: string) {
          sampleForgets.push(id);
        },
        async run(
          input: { sessionId?: string },
          callbacks: {
            session?(id: string): void | Promise<void>;
            started(scope: { sessionId: string; runId: string }): void | Promise<void>;
          },
        ) {
          const assigned = input.sessionId || "shared-local-1";
          sampleRuns.push(assigned);
          const scope = { sessionId: assigned, runId: randomUUID() };
          await callbacks.session?.(assigned);
          await callbacks.started(scope);
          return { ...scope, status: "completed" as const };
        },
      }),
      factory: {
        create: async (): Promise<HarnessAgent> => ({
          initialize: async () => sampleInfo,
          create: async (cwd) => ({ id: "sample-native", cwd, info: sampleInfo }),
          load: async (id, cwd) => ({ id, cwd, info: sampleInfo }),
          prompt: async () => ({ stopReason: "complete" }),
          cancel: async () => {},
          respondPermission: async () => {},
          close: async () => {},
        }),
      },
    };
    const metadata = new SQLiteHarnessMetadata(dbPath);
    const registry = new HarnessRegistry(metadata, [...baseProfiles, sampleProfile]);
    await registry.initialize();
    const port = applicationRuntimes({
      registry,
      scratchRoot: join(root, "scratch"),
      principal: async () => alice,
      codex: () => ({
        id: "codex",
        persistentSession: true,
        async forget(id) {
          codexForgets.push(id);
        },
        async run(input, callbacks) {
          const assigned = input.sessionId || "shared-local-1";
          codexRuns.push(assigned);
          const scope = { sessionId: assigned, runId: randomUUID() };
          await callbacks.session?.(assigned);
          await callbacks.started(scope);
          return { ...scope, status: "completed" };
        },
      }),
    });
    return { metadata, registry, port };
  };

  let stack = await openStack();
  let closedFirst = false;
  cleanups.push(() => {
    if (!closedFirst) stack.metadata.close();
  });

  // B2-R4-01: Unclaimed session IDs fail closed even with explicit runtimeId (codex or sample-ready) with zero provider calls.
  const explicitCodexCreation = stack.port.engine("alice", { runtimeId: "codex" }, root, "creation");
  const explicitSampleCreation = stack.port.engine("alice", { runtimeId: "sample-ready" }, root, "creation");
  await expect(
    explicitCodexCreation.run(
      { sessionId: "unclaimed-1", prompt: "Hi", instructions: "Create", tools: [], persistent: true },
      { signal: new AbortController().signal, started() {}, call: async () => ({ success: true, text: "ok" }) },
    ),
  ).rejects.toMatchObject({ code: "notFound" });
  await expect(explicitCodexCreation.forget?.("unclaimed-1")).rejects.toMatchObject({ code: "notFound" });
  await expect(
    explicitSampleCreation.run(
      { sessionId: "unclaimed-2", prompt: "Hi", instructions: "Create", tools: [], persistent: true },
      { signal: new AbortController().signal, started() {}, call: async () => ({ success: true, text: "ok" }) },
    ),
  ).rejects.toMatchObject({ code: "notFound" });
  await expect(explicitSampleCreation.forget?.("unclaimed-2")).rejects.toMatchObject({ code: "notFound" });
  // Non-legacy runtime cannot backfill an unbound session via claimLegacySession.
  await expect(explicitSampleCreation.claimLegacySession?.("unclaimed-2")).rejects.toMatchObject({ code: "notFound" });
  expect(codexRuns).toEqual([]);
  expect(sampleRuns).toEqual([]);

  // B2-R4-02: sample-ready creates persistent session "shared-local-1".
  const first = await explicitSampleCreation.run(
    { prompt: "First", instructions: "Create", tools: [], persistent: true },
    { signal: new AbortController().signal, started() {}, call: async () => ({ success: true, text: "ok" }) },
  );
  expect(first.sessionId).toBe("shared-local-1");

  // Second provider (codex) creates a new persistent session that returns the SAME local ID "shared-local-1":
  // transactional conflict check must reject with 409 conflict and preserve sample-ready's original binding.
  await expect(
    explicitCodexCreation.run(
      { prompt: "Colliding ID", instructions: "Create", tools: [], persistent: true },
      { signal: new AbortController().signal, started() {}, call: async () => ({ success: true, text: "ok" }) },
    ),
  ).rejects.toMatchObject({ code: "conflict" });

  // Unscoped purposes ("editorial", "knowledge") and sibling purpose ("bot-chat") cannot reuse or forget a "creation" binding.
  const editorialEngine = stack.port.engine("alice", { runtimeId: "sample-ready" }, root, "editorial");
  const knowledgeEngine = stack.port.engine("alice", {}, root, "knowledge");
  await expect(
    editorialEngine.run(
      { sessionId: "shared-local-1", prompt: "Wrong purpose", instructions: "Edit", tools: [] },
      { signal: new AbortController().signal, started() {}, call: async () => ({ success: true, text: "ok" }) },
    ),
  ).rejects.toMatchObject({ code: "conflict" });
  await expect(editorialEngine.forget?.("shared-local-1")).rejects.toMatchObject({ code: "conflict" });
  await expect(knowledgeEngine.forget?.("shared-local-1")).rejects.toMatchObject({ code: "conflict" });
  // Claiming an already-bound session under a different runtime or purpose also fails with conflict.
  await expect(explicitCodexCreation.claimLegacySession?.("shared-local-1")).rejects.toMatchObject({
    code: "conflict",
  });

  // Close & reopen SQLite: original binding must still belong to sample-ready (never overwritten by codex).
  stack.metadata.close();
  closedFirst = true;
  stack = await openStack();
  cleanups.push(() => stack.metadata.close());

  const reopenedImplicit = stack.port.engine("alice", {}, root, "creation");
  const resumed = await reopenedImplicit.run(
    { sessionId: "shared-local-1", prompt: "Resume original", instructions: "Create", tools: [], persistent: true },
    { signal: new AbortController().signal, started() {}, call: async () => ({ success: true, text: "ok" }) },
  );
  expect(resumed.sessionId).toBe("shared-local-1");
  expect(sampleRuns).toEqual(["shared-local-1", "shared-local-1"]);
  await reopenedImplicit.forget?.("shared-local-1");
  expect(sampleForgets).toEqual(["shared-local-1"]);
  expect(codexForgets).toEqual([]);
});

test("B2-R4-03: provider without forget fails with capabilityUnavailable, preserves SQLite binding across reopen, and keeps BotChatWorker cleanup blocked", async () => {
  const root = await temporaryDir("panda-b2-r4-03-");
  const dbPath = join(root, "no-forget.sqlite");
  const alice = { owner: "alice", administrator: true };

  const sampleInfo: HarnessAgentInfo = {
    catalogPhase: "initialize",
    protocol: "acp/1",
    capabilities: {
      text: true,
      imageInput: false,
      fileInput: false,
      tools: true,
      permissions: true,
      permissionModes: ["ask", "always-approve"],
      load: true,
      models: true,
      imageGeneration: "unknown",
    },
    models: [{ id: "no-forget-model", name: "No Forget", isDefault: true, efforts: [] }],
    currentModel: "no-forget-model",
    commands: [],
  };

  const openStack = async () => {
    const baseProfiles = harnessProfiles(root, mockDriver, {
      PATH: process.env.PATH,
      PANDA_FORCE_APP_SERVER_MODE: "isolated",
      PANDA_FORCE_HARNESS_PROFILES: "[]",
    });
    const noForgetProfile = {
      id: "no-forget-runtime",
      name: "No Forget Runtime",
      kind: "acme-acp",
      deployment: "local" as const,
      connectionSource: "process" as const,
      applicationScopes: ["creation", "bots"] as const,
      applicationEngine: () => ({
        id: "no-forget-runtime",
        persistentSession: true,
        // Intentionally omit optional forget()!
        async run(
          input: { sessionId?: string },
          callbacks: {
            session?(id: string): void | Promise<void>;
            started(scope: { sessionId: string; runId: string }): void | Promise<void>;
            call(call: {
              sessionId: string;
              runId: string;
              callId: string;
              name: string;
              arguments: Record<string, unknown>;
            }): Promise<unknown>;
          },
        ) {
          const assigned = input.sessionId || "nf-sess-1";
          const scope = { sessionId: assigned, runId: randomUUID() };
          await callbacks.session?.(assigned);
          await callbacks.started(scope);
          await callbacks.call({
            ...scope,
            callId: randomUUID(),
            name: "panda_bot_chat_reply",
            arguments: { text: "Reply from no-forget provider" },
          });
          return { ...scope, status: "completed" as const };
        },
      }),
      factory: {
        create: async (): Promise<HarnessAgent> => ({
          initialize: async () => sampleInfo,
          create: async (cwd) => ({ id: "nf-native", cwd, info: sampleInfo }),
          load: async (id, cwd) => ({ id, cwd, info: sampleInfo }),
          prompt: async () => ({ stopReason: "complete" }),
          cancel: async () => {},
          respondPermission: async () => {},
          close: async () => {},
        }),
      },
    };
    const metadata = new SQLiteHarnessMetadata(dbPath);
    const registry = new HarnessRegistry(metadata, [...baseProfiles, noForgetProfile]);
    await registry.initialize();
    const port = applicationRuntimes({
      registry,
      scratchRoot: join(root, "scratch"),
      principal: async () => alice,
      codex: () => ({
        id: "codex",
        persistentSession: true,
        run: async (_input, callbacks) => {
          const scope = { sessionId: "codex-unused", runId: randomUUID() };
          await callbacks.started(scope);
          return { ...scope, status: "completed" };
        },
      }),
    });
    return { metadata, registry, port };
  };

  let stack = await openStack();
  let closedFirst = false;
  cleanups.push(() => {
    if (!closedFirst) stack.metadata.close();
  });

  // 1. Direct port forget() fails with capabilityUnavailable and preserves binding across SQLite reopen.
  const store = new BotStore(":memory:");
  let stopped = false;
  cleanups.push(() => store.close());
  const bot = store.createBot("alice", {
    name: "NoForget Chat Bot",
    code: "no-forget-chat",
    runtimeId: "no-forget-runtime",
    model: "no-forget-model",
  });
  const service = new BotChatService(store);
  const worker = new BotChatWorker(
    store,
    (b) => stack.port.engine(b.owner, b, root, "bot-chat"),
    () => root,
  );
  cleanups.push(async () => {
    stopped = true;
    await worker.close();
  });

  await service.send("alice", bot.id, { requestId: randomUUID(), generation: 1, text: "Hello" });
  await worker.tick();
  for (let i = 0; i < 200; i++) {
    if (stopped) throw new Error("Stopped during send");
    if (!(await service.snapshot("alice", bot.id)).busy) break;
    await Bun.sleep(10);
  }
  expect(await stack.metadata.list("app-session", "alice")).toHaveLength(1);

  // Direct forget must reject with capabilityUnavailable and NOT delete the app-session binding.
  const chatEngine = stack.port.engine("alice", { runtimeId: "no-forget-runtime" }, root, "bot-chat");
  await expect(chatEngine.forget?.("nf-sess-1")).rejects.toMatchObject({ code: "capabilityUnavailable" });
  expect(await stack.metadata.list("app-session", "alice")).toHaveLength(1);

  // Triggering BotChatService.clear() queues engine cleanup; BotChatWorker must mark it blocked (providerDeletionUnavailable)
  // rather than deleting the cleanup job or removing the durable binding.
  await service.clear("alice", bot.id, { requestId: randomUUID(), generation: 1 });
  await worker.tick();
  let cleanupRows = await store.workspace.list("alice", "cleanup", { botId: bot.id, limit: 20 });
  for (let i = 0; i < 100; i++) {
    if (stopped) throw new Error("Stopped during cleanup");
    cleanupRows = await store.workspace.list("alice", "cleanup", { botId: bot.id, limit: 20 });
    const engineCleanup = cleanupRows.find((r) => (r.data as { type?: string }).type === "engine");
    if (engineCleanup && engineCleanup.state === "blocked") break;
    await Bun.sleep(10);
  }
  const engineCleanup = cleanupRows.find((r) => (r.data as { type?: string }).type === "engine");
  expect(engineCleanup).toBeDefined();
  expect(engineCleanup?.state).toBe("blocked");
  expect((engineCleanup?.data as { failure?: string }).failure).toBe("providerDeletionUnavailable");

  // Reopen SQLite and verify the binding is still preserved for future retry once deletion becomes available.
  stack.metadata.close();
  closedFirst = true;
  stack = await openStack();
  cleanups.push(() => stack.metadata.close());
  expect(await stack.metadata.list("app-session", "alice")).toHaveLength(1);
});

test("B2-R4-04: real Codex ephemeral editorial and project-memory runs write zero app-session bindings across reopen, while persistent runs persist bindings", async () => {
  const root = await temporaryDir("panda-b2-r4-04-");
  const dbPath = join(root, "ephemeral-codex.sqlite");
  const alice = { owner: "alice", administrator: true };

  let threadSeq = 0;
  const startParams: Array<Record<string, unknown>> = [];
  const transportFactory: CodexTransportFactory = (options) => {
    let closed = false;
    return {
      connected: true,
      fullyStopped: () => closed,
      start() {},
      sendRaw() {},
      cancelRestart() {},
      rejectPending() {},
      terminate() {
        closed = true;
      },
      async request(method, params) {
        if (method === "model/list") {
          return {
            data: [
              {
                id: "gpt-legacy",
                model: "gpt-legacy",
                isDefault: true,
                defaultReasoningEffort: "medium",
                supportedReasoningEfforts: [{ reasoningEffort: "medium" }],
              },
            ],
          };
        }
        if (method === "thread/start") {
          startParams.push((params as Record<string, unknown>) ?? {});
          return { thread: { id: `codex-thread-${++threadSeq}` } };
        }
        if (method === "turn/start") {
          const p = params as { threadId: string };
          const turnId = `turn-${threadSeq}`;
          setTimeout(() => {
            options.onMessage({
              method: "turn/completed",
              params: {
                threadId: p.threadId,
                turn: { id: turnId, status: "completed" },
              },
            });
          }, 0);
          return { turn: { id: turnId } };
        }
        return {};
      },
    };
  };

  const openStack = async () => {
    const baseProfiles = harnessProfiles(root, mockDriver, {
      PATH: process.env.PATH,
      PANDA_FORCE_APP_SERVER_MODE: "isolated",
      PANDA_FORCE_HARNESS_PROFILES: "[]",
    });
    const metadata = new SQLiteHarnessMetadata(dbPath);
    const registry = new HarnessRegistry(metadata, baseProfiles);
    await registry.initialize();
    const port = applicationRuntimes({
      registry,
      scratchRoot: join(root, "scratch"),
      principal: async () => alice,
      codex: (selection, directory, purpose) =>
        createCodexApplicationEngine(
          {
            connection: { mode: "isolated" },
            scratchDirectory: directory,
            version: "test",
            purpose,
            ...(selection.model ? { model: selection.model } : {}),
            effort: selection.effort ?? "",
            timeoutMs: 30000,
          },
          transportFactory,
        ),
    });
    return { metadata, registry, port };
  };

  let stack = await openStack();
  let closedFirst = false;
  cleanups.push(() => {
    if (!closedFirst) stack.metadata.close();
  });

  // Run 3 ephemeral editorial passes + 1 ephemeral project-memory pass through real createCodexApplicationEngine.
  const editorialTool = [
    { name: "panda_editorial_submit", description: "Submit editorial result", inputSchema: { type: "object" } },
  ];
  const memoryTool = [
    { name: "panda_memory_submit", description: "Submit memory result", inputSchema: { type: "object" } },
  ];
  const botTool = [{ name: "panda_bot_decide", description: "Submit bot decision", inputSchema: { type: "object" } }];
  for (let i = 0; i < 3; i++) {
    const res = await stack.port
      .engine("alice", {}, root, "editorial")
      .run(
        { prompt: `Editorial check ${i + 1}`, instructions: "Proofread", tools: editorialTool },
        { signal: new AbortController().signal, started() {}, call: async () => ({ success: true, text: "ok" }) },
      );
    expect(res.status).toBe("completed");
  }
  const memoryRes = await stack.port
    .engine("alice", {}, root, "project-memory")
    .run(
      { prompt: "Collect memory", instructions: "Collect", tools: memoryTool },
      { signal: new AbortController().signal, started() {}, call: async () => ({ success: true, text: "ok" }) },
    );
  expect(memoryRes.status).toBe("completed");

  expect(startParams).toHaveLength(4);
  expect(startParams.every((p) => p.ephemeral === true)).toBe(true);
  expect(await stack.metadata.list("app-session", "alice")).toHaveLength(0);

  // Close & reopen SQLite -> still 0 app-session bindings.
  stack.metadata.close();
  closedFirst = true;
  stack = await openStack();
  cleanups.push(() => stack.metadata.close());
  expect(await stack.metadata.list("app-session", "alice")).toHaveLength(0);

  // Persistent Bot run (persistent: true) sends ephemeral: false and DOES record 1 durable app-session binding.
  const persistentRes = await stack.port
    .engine("alice", { runtimeId: "codex" }, root, "bots")
    .run(
      { prompt: "Persistent bot run", instructions: "Decide", tools: botTool, persistent: true },
      { signal: new AbortController().signal, started() {}, call: async () => ({ success: true, text: "ok" }) },
    );
  expect(persistentRes.status).toBe("completed");
  expect(startParams.at(-1)?.ephemeral).toBe(false);
  expect(await stack.metadata.list("app-session", "alice")).toHaveLength(1);
});

async function createCustomSocketBotHarness(
  prefix: string,
  options: { failNextBindingTransaction?: () => boolean } = {},
) {
  const root = await temporaryDir(prefix);
  const alice = { owner: "alice", administrator: true };

  let customCounter = 0;
  let codexCounter = 0;
  const customCalls: Array<{ inputSessionId?: string; assignedSessionId: string; prompt: string }> = [];
  const codexCalls: Array<{ inputSessionId?: string; assignedSessionId: string; prompt: string }> = [];

  const stubInfo: HarnessAgentInfo = {
    catalogPhase: "initialize",
    protocol: "codex/app-server",
    capabilities: {
      text: true,
      imageInput: false,
      fileInput: false,
      tools: true,
      permissions: true,
      permissionModes: ["ask", "always-approve"],
      load: true,
      models: true,
      imageGeneration: "unknown",
    },
    models: [{ id: "gpt-custom", name: "GPT Custom", isDefault: true, efforts: [] }],
    currentModel: "gpt-custom",
    commands: [],
  };

  const makeDecisionRunner =
    (
      label: string,
      calls: Array<{ inputSessionId?: string; assignedSessionId: string; prompt: string }>,
      nextId: () => string,
    ) =>
    async (
      input: { prompt: string; sessionId?: string },
      callbacks: {
        session?(id: string): void | Promise<void>;
        started(scope: { sessionId: string; runId: string }): void | Promise<void>;
        call(call: {
          sessionId: string;
          runId: string;
          callId: string;
          name: string;
          arguments: Record<string, unknown>;
        }): Promise<unknown>;
      },
    ) => {
      const assignedSessionId = input.sessionId || nextId();
      calls.push({ inputSessionId: input.sessionId, assignedSessionId, prompt: input.prompt });
      const scope = { sessionId: assignedSessionId, runId: randomUUID() };
      const parsed = JSON.parse(input.prompt) as { taskId: string };
      await callbacks.session?.(assignedSessionId);
      await callbacks.started(scope);
      await callbacks.call({
        ...scope,
        callId: randomUUID(),
        name: "panda_bot_decide",
        arguments: { taskId: parsed.taskId, decision: "complete", reason: `Handled by ${label}` },
      });
      return { ...scope, status: "completed" as const };
    };

  const rawProfiles = harnessProfiles(root, mockDriver, {
    PATH: process.env.PATH,
    PANDA_FORCE_APP_SERVER_MODE: "isolated",
    PANDA_FORCE_HARNESS_PROFILES: "[]",
    PANDA_FORCE_CODEX_HARNESS_PROFILES: JSON.stringify([
      { id: "custom-codex", name: "Custom Codex Socket", socketPath: join(root, "custom-codex.sock") },
    ]),
  });
  const profiles = rawProfiles.map((profile) =>
    profile.id === "custom-codex"
      ? {
          ...profile,
          applicationEngine: () => ({
            id: "custom-codex",
            persistentSession: true,
            forget: async () => {},
            run: makeDecisionRunner("custom-codex", customCalls, () => `custom-sock-${++customCounter}`),
          }),
          factory: {
            create: async (): Promise<HarnessAgent> => ({
              initialize: async () => stubInfo,
              create: async (cwd) => ({ id: "custom-native", cwd, info: stubInfo }),
              load: async (id, cwd) => ({ id, cwd, info: stubInfo }),
              prompt: async () => ({ stopReason: "complete" }),
              cancel: async () => {},
              respondPermission: async () => {},
              close: async () => {},
            }),
          },
        }
      : profile,
  );

  const rawMetadata = new SQLiteHarnessMetadata(join(root, "custom-socket-harness.sqlite"));
  cleanups.push(() => rawMetadata.close());
  const metadata = {
    read: rawMetadata.read.bind(rawMetadata),
    list: rawMetadata.list.bind(rawMetadata),
    close: rawMetadata.close.bind(rawMetadata),
    transaction: async <T>(work: Parameters<SQLiteHarnessMetadata["transaction"]>[0]): Promise<T> => {
      if (options.failNextBindingTransaction?.()) throw new Error("Simulated metadata storage error");
      return rawMetadata.transaction(work) as Promise<T>;
    },
  };
  const registry = new HarnessRegistry(metadata, profiles);
  await registry.initialize();

  const port = applicationRuntimes({
    registry,
    scratchRoot: join(root, "scratch"),
    principal: async () => alice,
    codex: () => ({
      id: "codex",
      persistentSession: true,
      forget: async () => {},
      run: makeDecisionRunner("codex", codexCalls, () => `codex-default-${++codexCounter}`),
    }),
  });

  const store = new BotStore(":memory:");
  let stopped = false;
  cleanups.push(() => store.close());
  const worker = new BotWorker(store, (bot) => port.engine(bot.owner, bot, root, "bots"), join(root, "bot-scratch"));
  cleanups.push(async () => {
    stopped = true;
    await worker.close();
  });

  const waitTask = async (taskId: string) => {
    await worker.tick();
    for (let i = 0; i < 200; i++) {
      if (stopped) throw new Error("Custom socket harness closed during wait");
      const current = store.task("alice", taskId);
      if (current.status === "completed" || current.status === "review") return current;
      await Bun.sleep(10);
    }
    throw new Error(`Bot task ${taskId} did not finish`);
  };

  return { root, alice, metadata: rawMetadata, registry, port, store, waitTask, customCalls, codexCalls };
}

test("B2-R5-01a: custom Codex Socket legacy Bot starts fresh cleanly, persists new binding for subsequent resume, and keeps new Socket and default Codex controls intact", async () => {
  const { store, waitTask, customCalls, codexCalls } = await createCustomSocketBotHarness("panda-b2-r5-01a-");

  // 1. Legacy Bot explicitly bound to custom-codex with pre-existing sessionId and no app-session binding:
  // safely starts fresh on custom-codex without passing the unverified legacy ID, then completes and binds.
  const legacySocketBot = store.createBot("alice", {
    name: "Legacy Socket Bot",
    code: "legacy-socket",
    runtimeId: "custom-codex",
  });
  store.setSession("alice", legacySocketBot.id, "legacy-socket-sess-1");
  const task1 = store.submit(
    store.bot("alice", legacySocketBot.id),
    { externalTaskId: "sock-1", instructions: "Decide", input: { text: "Upgraded socket bot", images: [] } },
    "sock-1",
  ).task;
  const done1 = await waitTask(task1.id);
  expect(done1.status).toBe("completed");
  expect(done1.sessionId).toBe("custom-sock-1");
  expect(done1.sessionRuntimeId).toBe("custom-codex");
  expect(store.bot("alice", legacySocketBot.id).sessionId).toBe("custom-sock-1");
  expect(store.bot("alice", legacySocketBot.id).sessionRuntimeId).toBe("custom-codex");
  expect(customCalls).toHaveLength(1);
  expect(customCalls[0]?.inputSessionId).toBeUndefined();

  // Subsequent task on the upgraded custom-codex Bot resumes the newly bound session.
  const task1Next = store.submit(
    store.bot("alice", legacySocketBot.id),
    { externalTaskId: "sock-1b", instructions: "Decide", input: { text: "Follow-up", images: [] } },
    "sock-1b",
  ).task;
  const done1Next = await waitTask(task1Next.id);
  expect(done1Next.status).toBe("completed");
  expect(done1Next.sessionId).toBe("custom-sock-1");
  expect(customCalls[1]?.inputSessionId).toBe("custom-sock-1");

  // 2. Control: brand-new custom-codex Bot completes with a fresh session.
  const newSocketBot = store.createBot("alice", {
    name: "New Socket Bot",
    code: "new-socket",
    runtimeId: "custom-codex",
  });
  const task2 = store.submit(
    store.bot("alice", newSocketBot.id),
    { externalTaskId: "sock-2", instructions: "Decide", input: { text: "New socket bot", images: [] } },
    "sock-2",
  ).task;
  const done2 = await waitTask(task2.id);
  expect(done2.status).toBe("completed");
  expect(done2.sessionId).toBe("custom-sock-2");
  expect(done2.sessionRuntimeId).toBe("custom-codex");

  // 3. Control: default Codex legacy Bot still claims and resumes its original Codex session.
  const defaultCodexBot = store.createBot("alice", { name: "Legacy Default Codex", code: "legacy-default" });
  store.setSession("alice", defaultCodexBot.id, "legacy-default-codex-1");
  const task3 = store.submit(
    store.bot("alice", defaultCodexBot.id),
    { externalTaskId: "sock-3", instructions: "Decide", input: { text: "Default codex", images: [] } },
    "sock-3",
  ).task;
  const done3 = await waitTask(task3.id);
  expect(done3.status).toBe("completed");
  expect(done3.sessionId).toBe("legacy-default-codex-1");
  expect(done3.sessionRuntimeId).toBe("codex");
  expect(codexCalls).toHaveLength(1);
  expect(codexCalls[0]?.inputSessionId).toBe("legacy-default-codex-1");
});

test("B2-R5-01b: safe startFresh preserves reviewHistory and never downgrades conflicts, revoked scope, storage errors, or direct unknown session calls", async () => {
  let failStorageOnce = false;
  const { root, alice, registry, port, store, waitTask, customCalls, codexCalls } = await createCustomSocketBotHarness(
    "panda-b2-r5-01b-",
    {
      failNextBindingTransaction: () => {
        if (!failStorageOnce) return false;
        failStorageOnce = false;
        return true;
      },
    },
  );

  // 1. Legacy custom-codex task with human reviewHistory preserves reviewHistory when starting fresh.
  const reviewBot = store.createBot("alice", {
    name: "Review Socket Bot",
    code: "review-socket",
    runtimeId: "custom-codex",
  });
  store.setSession("alice", reviewBot.id, "legacy-review-sock-1");
  const submitted = store.submit(
    store.bot("alice", reviewBot.id),
    { externalTaskId: "rev-1", instructions: "Decide", input: { text: "Needs human answer", images: [] } },
    "rev-1",
  ).task;
  // Simulate a pre-upgrade task already waiting in review with a legacy sessionId, then answered by a human.
  const claim = store.claim([])!;
  expect(claim.task.id).toBe(submitted.id);
  claim.task.status = "review";
  claim.task.decision = "review";
  claim.task.sessionId = "legacy-review-sock-1";
  claim.task.review = {
    id: "rev-q1",
    question: "Approve vendor invoice?",
    options: [
      { id: "approve", label: "Approve" },
      { id: "reject", label: "Reject" },
    ],
  };
  store.update(claim.task, claim.lease, true);
  store.review("alice", submitted.id, { reviewId: "rev-q1", optionId: "approve", message: "Approved by finance" });

  const doneReview = await waitTask(submitted.id);
  expect(doneReview.status).toBe("completed");
  expect(doneReview.sessionId).toBe("custom-sock-1");
  expect(customCalls).toHaveLength(1);
  expect(customCalls[0]?.inputSessionId).toBeUndefined();
  expect(customCalls[0]?.prompt).toContain("Approved by finance");

  // 2. Binding conflict: session already bound to default codex must fail closed (never downgrade to startFresh).
  await port.engine("alice", { runtimeId: "codex" }, root, "bots").claimLegacySession?.("bound-to-codex-1");
  const conflictBot = store.createBot("alice", {
    name: "Conflict Socket Bot",
    code: "conflict-socket",
    runtimeId: "custom-codex",
  });
  store.setSession("alice", conflictBot.id, "bound-to-codex-1");
  const conflictTask = store.submit(
    store.bot("alice", conflictBot.id),
    { externalTaskId: "conf-1", instructions: "Decide", input: { text: "Conflict check", images: [] } },
    "conf-1",
  ).task;
  const doneConflict = await waitTask(conflictTask.id);
  expect(doneConflict.status).toBe("review");
  expect(doneConflict.failure).toBe("execution");
  expect(customCalls).toHaveLength(1);
  expect(codexCalls).toEqual([]);

  // 3. Storage error during binding lookup must NOT downgrade to startFresh or invoke the provider.
  const storageErrBot = store.createBot("alice", {
    name: "Storage Error Socket Bot",
    code: "storage-err-socket",
    runtimeId: "custom-codex",
  });
  store.setSession("alice", storageErrBot.id, "legacy-storage-err-1");
  const storageErrTask = store.submit(
    store.bot("alice", storageErrBot.id),
    { externalTaskId: "err-1", instructions: "Decide", input: { text: "Storage failure", images: [] } },
    "err-1",
  ).task;
  failStorageOnce = true;
  const doneStorageErr = await waitTask(storageErrTask.id);
  expect(doneStorageErr.status).toBe("review");
  expect(doneStorageErr.failure).toBe("execution");
  expect(customCalls).toHaveLength(1);

  // 4. Direct run/forget and non-startFresh claim on unknown session still reject with notFound (zero provider calls).
  const directCustom = port.engine("alice", { runtimeId: "custom-codex" }, root, "bots");
  await expect(
    directCustom.run(
      { sessionId: "unknown-direct-1", prompt: "Hi", instructions: "Decide", tools: [], persistent: true },
      { signal: new AbortController().signal, started() {}, call: async () => ({ success: true, text: "ok" }) },
    ),
  ).rejects.toMatchObject({ code: "notFound" });
  await expect(directCustom.forget?.("unknown-direct-1")).rejects.toMatchObject({ code: "notFound" });
  await expect(directCustom.claimLegacySession?.("unknown-direct-1")).rejects.toMatchObject({ code: "notFound" });

  // 5. Revoked scope (botEnabled=false) on custom-codex must NOT downgrade or dispatch.
  const customRt = (await registry.catalog(alice)).runtimes.find((r) => r.id === "custom-codex")!;
  await registry.configure(alice, { ...customRt, botEnabled: false });
  const revokedTask = store.submit(
    store.bot("alice", storageErrBot.id),
    { externalTaskId: "revoked-1", instructions: "Decide", input: { text: "Revoked scope", images: [] } },
    "revoked-1",
  ).task;
  const doneRevoked = await waitTask(revokedTask.id);
  expect(doneRevoked.status).toBe("review");
  expect(doneRevoked.failure).toBe("execution");
  expect(customCalls).toHaveLength(1);
});

async function verifyCleanupQueueFailureRecovery(failureMode: "throw" | "false") {
  const root = await temporaryDir(`panda-b2-r5-02a-${failureMode}-`);
  const harnessDb = join(root, "harness.sqlite");
  const botsDb = join(root, "bots.sqlite");
  const alice = { owner: "alice", administrator: true };

  const forgotten: string[] = [];
  let targetCleanupRowId: string | null = null;
  const stubInfo: HarnessAgentInfo = {
    catalogPhase: "initialize",
    protocol: "codex/app-server",
    capabilities: {
      text: true,
      imageInput: false,
      fileInput: false,
      tools: true,
      permissions: true,
      permissionModes: ["ask", "always-approve"],
      load: true,
      models: true,
      imageGeneration: "unknown",
    },
    models: [{ id: "gpt-custom", name: "GPT Custom", isDefault: true, efforts: [] }],
    currentModel: "gpt-custom",
    commands: [],
  };

  const openStack = async (failRemovalOnce: boolean) => {
    const rawProfiles = harnessProfiles(root, mockDriver, {
      PATH: process.env.PATH,
      PANDA_FORCE_APP_SERVER_MODE: "isolated",
      PANDA_FORCE_HARNESS_PROFILES: "[]",
      PANDA_FORCE_CODEX_HARNESS_PROFILES: JSON.stringify([
        { id: "custom-codex", name: "Custom Codex Socket", socketPath: join(root, "custom-codex.sock") },
      ]),
    });
    const profiles = rawProfiles.map((profile) =>
      profile.id === "custom-codex"
        ? {
            ...profile,
            applicationEngine: () => ({
              id: "custom-codex",
              persistentSession: true,
              async forget(id: string) {
                forgotten.push(id);
              },
              async run(
                input: { sessionId?: string },
                callbacks: {
                  session?(id: string): void | Promise<void>;
                  started(scope: { sessionId: string; runId: string }): void | Promise<void>;
                  call(call: {
                    sessionId: string;
                    runId: string;
                    callId: string;
                    name: string;
                    arguments: Record<string, unknown>;
                  }): Promise<unknown>;
                },
              ) {
                const assigned = input.sessionId || `sock-chat-${failureMode}`;
                const scope = { sessionId: assigned, runId: randomUUID() };
                await callbacks.session?.(assigned);
                await callbacks.started(scope);
                await callbacks.call({
                  ...scope,
                  callId: randomUUID(),
                  name: "panda_bot_chat_reply",
                  arguments: { text: "Hello from custom socket" },
                });
                return { ...scope, status: "completed" as const };
              },
            }),
            factory: {
              create: async (): Promise<HarnessAgent> => ({
                initialize: async () => stubInfo,
                create: async (cwd) => ({ id: "custom-native", cwd, info: stubInfo }),
                load: async (id, cwd) => ({ id, cwd, info: stubInfo }),
                prompt: async () => ({ stopReason: "complete" }),
                cancel: async () => {},
                respondPermission: async () => {},
                close: async () => {},
              }),
            },
          }
        : profile,
    );

    const metadata = new SQLiteHarnessMetadata(harnessDb);
    const registry = new HarnessRegistry(metadata, profiles);
    await registry.initialize();
    const port = applicationRuntimes({
      registry,
      scratchRoot: join(root, "scratch"),
      principal: async () => alice,
      codex: () => ({
        id: "codex",
        persistentSession: true,
        forget: async () => {},
        run: async (_input, callbacks) => {
          const scope = { sessionId: "unused-codex", runId: randomUUID() };
          await callbacks.started(scope);
          return { ...scope, status: "completed" };
        },
      }),
    });

    const store = new BotStore(botsDb);
    let injected = false;
    const originalBatch = store.workspace.batch.bind(store.workspace);
    if (failRemovalOnce) {
      store.workspace.batch = async (owner, mutation) => {
        if (
          !injected &&
          targetCleanupRowId &&
          mutation.puts?.some(
            (p) =>
              p.kind === "cleanup" &&
              p.id === targetCleanupRowId &&
              (p.data as { phase?: string }).phase === "settling",
          )
        ) {
          injected = true;
          if (failureMode === "throw") throw new Error("Simulated SQLite queue write-back failure");
          return false;
        }
        return originalBatch(owner, mutation);
      };
    }
    const service = new BotChatService(store);
    const worker = new BotChatWorker(
      store,
      (b) => port.engine(b.owner, b, root, "bot-chat"),
      () => root,
    );
    return { metadata, registry, port, store, service, worker, originalBatch };
  };

  const first = await openStack(true);
  let closedFirst = false;
  let stopped = false;
  cleanups.push(async () => {
    stopped = true;
    if (!closedFirst) {
      await first.worker.close();
      first.store.close();
      first.metadata.close();
    }
  });

  const bot = first.store.createBot("alice", {
    name: "Socket Chat Bot",
    code: `sock-chat-${failureMode}`,
    runtimeId: "custom-codex",
    model: "gpt-custom",
  });
  await first.service.send("alice", bot.id, { requestId: randomUUID(), generation: 1, text: "Ping" });
  await first.worker.tick();
  for (let i = 0; i < 200; i++) {
    if (stopped) throw new Error("Stopped during send");
    if (!(await first.service.snapshot("alice", bot.id)).busy) break;
    await Bun.sleep(10);
  }
  expect(await first.metadata.list("app-session", "alice")).toHaveLength(1);

  // Queue engine cleanup and capture the exact engine cleanup row ID before ticking the worker.
  await first.service.clear("alice", bot.id, { requestId: randomUUID(), generation: 1 });
  const queuedRows = await first.store.workspace.list("alice", "cleanup", { botId: bot.id, limit: 20 });
  const queuedEngine = queuedRows.find((r) => (r.data as { type?: string }).type === "engine");
  expect(queuedEngine).toBeDefined();
  targetCleanupRowId = queuedEngine!.id;

  // Provider deletes once, Harness removes binding & writes confirmed receipt, then queue write-back fails once.
  await first.worker.tick();
  let pendingRow;
  for (let i = 0; i < 100; i++) {
    if (stopped) throw new Error("Stopped during first cleanup");
    const rows = await first.store.workspace.list("alice", "cleanup", { botId: bot.id, limit: 20 });
    const engineRow = rows.find((r) => r.id === targetCleanupRowId);
    if (engineRow && engineRow.state === "pending" && (engineRow.data as { attempts?: number }).attempts === 1) {
      pendingRow = engineRow;
      break;
    }
    await Bun.sleep(10);
  }
  expect(forgotten).toEqual([`sock-chat-${failureMode}`]);
  expect(await first.metadata.list("app-session", "alice")).toHaveLength(0);
  expect(pendingRow).toBeDefined();
  const cleanupId = (pendingRow!.data as { cleanupId?: string }).cleanupId;
  expect(typeof cleanupId).toBe("string");
  const receipt = await readApplicationSessionDeleteReceipt(first.metadata, "alice", cleanupId!);
  expect(receipt).toMatchObject({
    cleanupId,
    sessionId: `sock-chat-${failureMode}`,
    runtimeId: "custom-codex",
    purpose: "bot-chat",
    status: "confirmed",
  });

  // Close BOTH SQLite databases completely.
  await first.worker.close();
  first.store.close();
  first.metadata.close();
  closedFirst = true;

  // Reopen BOTH SQLite databases, rebuild registry & worker, advance dueAt to avoid waiting on backoff.
  const second = await openStack(false);
  cleanups.push(async () => {
    await second.worker.close();
    second.store.close();
    second.metadata.close();
  });
  const reopenedRows = await second.store.workspace.list("alice", "cleanup", { botId: bot.id, limit: 20 });
  const reopenedEngine = reopenedRows.find((r) => r.id === targetCleanupRowId)!;
  expect((reopenedEngine.data as { cleanupId?: string }).cleanupId).toBe(cleanupId);
  const rescheduled = await second.store.workspace.batch("alice", {
    checks: [{ kind: reopenedEngine.kind, id: reopenedEngine.id, version: reopenedEngine.version }],
    puts: [
      {
        kind: reopenedEngine.kind,
        id: reopenedEngine.id,
        botId: reopenedEngine.botId,
        state: "pending",
        dueAt: 0,
        expiresAt: reopenedEngine.expiresAt,
        data: reopenedEngine.data,
      },
    ],
  });
  expect(rescheduled).toBe(true);

  await second.worker.tick();
  for (let i = 0; i < 100; i++) {
    if (stopped) throw new Error("Stopped during retry");
    const rows = await second.store.workspace.list("alice", "cleanup", { botId: bot.id, limit: 20 });
    if (!rows.some((r) => r.id === targetCleanupRowId)) break;
    await Bun.sleep(10);
  }

  // Queue row automatically completed, provider delete count remains strictly 1.
  const remaining = await second.store.workspace.list("alice", "cleanup", { botId: bot.id, limit: 20 });
  expect(remaining.some((r) => r.id === targetCleanupRowId)).toBe(false);
  expect(forgotten).toEqual([`sock-chat-${failureMode}`]);
}

test("B2-R5-02a: confirmed deletion receipt recovers BotChatWorker cleanup across reopen when queue write-back throws", async () => {
  await verifyCleanupQueueFailureRecovery("throw");
});

test("B2-R5-02b: confirmed deletion receipt recovers BotChatWorker cleanup across reopen when queue conditional batch returns false", async () => {
  await verifyCleanupQueueFailureRecovery("false");
});

test("B2-R5-02c: deletion receipts handle uncertain provider retry, block mid-delete resume, isolate operations across reused native IDs, and prune expired confirmed receipts", async () => {
  const root = await temporaryDir("panda-b2-r5-02b-");
  const alice = { owner: "alice", administrator: true };

  let currentNow = 10_000_000_000;
  let failDeleteOnce = true;
  const remoteSessions = new Set<string>();
  const deleteCalls: string[] = [];

  const stubInfo: HarnessAgentInfo = {
    catalogPhase: "initialize",
    protocol: "codex/app-server",
    capabilities: {
      text: true,
      imageInput: false,
      fileInput: false,
      tools: true,
      permissions: true,
      permissionModes: ["ask", "always-approve"],
      load: true,
      models: true,
      imageGeneration: "unknown",
    },
    models: [{ id: "gpt-custom", name: "GPT Custom", isDefault: true, efforts: [] }],
    currentModel: "gpt-custom",
    commands: [],
  };

  const rawProfiles = harnessProfiles(root, mockDriver, {
    PATH: process.env.PATH,
    PANDA_FORCE_APP_SERVER_MODE: "isolated",
    PANDA_FORCE_HARNESS_PROFILES: "[]",
    PANDA_FORCE_CODEX_HARNESS_PROFILES: JSON.stringify([
      { id: "custom-codex", name: "Custom Codex Socket", socketPath: join(root, "custom-codex.sock") },
    ]),
  });
  const profiles = rawProfiles.map((profile) =>
    profile.id === "custom-codex"
      ? {
          ...profile,
          applicationEngine: () => ({
            id: "custom-codex",
            persistentSession: true,
            idempotentForget: true,
            async forget(id: string) {
              deleteCalls.push(id);
              if (failDeleteOnce) {
                failDeleteOnce = false;
                // Simulate remote deletion succeeding right before transport timeout (uncertain outcome).
                remoteSessions.delete(id);
                throw new Error("Simulated transport timeout after remote delete");
              }
              // Idempotent provider delete: succeeds cleanly when remote session is already gone or present.
              remoteSessions.delete(id);
            },
            async run(
              input: { sessionId?: string },
              callbacks: {
                session?(id: string): void | Promise<void>;
                started(scope: { sessionId: string; runId: string }): void | Promise<void>;
              },
            ) {
              const assigned = input.sessionId || "reused-native-1";
              remoteSessions.add(assigned);
              const scope = { sessionId: assigned, runId: randomUUID() };
              await callbacks.session?.(assigned);
              await callbacks.started(scope);
              return { ...scope, status: "completed" as const };
            },
          }),
          factory: {
            create: async (): Promise<HarnessAgent> => ({
              initialize: async () => stubInfo,
              create: async (cwd) => ({ id: "custom-native", cwd, info: stubInfo }),
              load: async (id, cwd) => ({ id, cwd, info: stubInfo }),
              prompt: async () => ({ stopReason: "complete" }),
              cancel: async () => {},
              respondPermission: async () => {},
              close: async () => {},
            }),
          },
        }
      : profile,
  );

  const metadata = new SQLiteHarnessMetadata(join(root, "receipt-edge.sqlite"));
  cleanups.push(() => metadata.close());
  const registry = new HarnessRegistry(metadata, profiles);
  await registry.initialize();
  const port = applicationRuntimes({
    registry,
    scratchRoot: join(root, "scratch"),
    principal: async () => alice,
    codex: () => ({
      id: "codex",
      persistentSession: true,
      forget: async () => {},
      run: async (_input, callbacks) => {
        const scope = { sessionId: "unused", runId: randomUUID() };
        await callbacks.started(scope);
        return { ...scope, status: "completed" };
      },
    }),
  });

  const engine = port.engine("alice", { runtimeId: "custom-codex" }, root, "bot-chat");
  const created1 = await engine.run(
    { prompt: "First", instructions: "Chat", tools: [], persistent: true },
    { signal: new AbortController().signal, started() {}, call: async () => ({ success: true, text: "ok" }) },
  );
  expect(created1.sessionId).toBe("reused-native-1");
  const binding1 = await readApplicationSessionBinding(metadata, "alice", "reused-native-1");
  expect(binding1?.bindingId).toBeDefined();

  // 1. Uncertain provider outcome: remote deleted, local threw before confirming receipt ->
  // binding remains (marked deletingBy) and pending receipt is persisted; resume/claim is blocked mid-deletion.
  await expect(engine.forget?.("reused-native-1", { cleanupId: "clean-op-1" })).rejects.toThrow("transport timeout");
  expect(await readApplicationSessionDeleteReceipt(metadata, "alice", "clean-op-1")).toMatchObject({
    status: "pending",
    bindingId: binding1!.bindingId,
  });
  await expect(
    engine.run(
      { sessionId: "reused-native-1", prompt: "Resume mid-delete", instructions: "Chat", tools: [], persistent: true },
      { signal: new AbortController().signal, started() {}, call: async () => ({ success: true, text: "ok" }) },
    ),
  ).rejects.toMatchObject({ code: "conflict" });
  // A different cleanup operation cannot take over a binding actively being deleted by clean-op-1.
  await expect(engine.forget?.("reused-native-1", { cleanupId: "clean-op-other" })).rejects.toMatchObject({
    code: "conflict",
  });

  // Retry with the same cleanupId succeeds via idempotent provider check and commits confirmed receipt + removes binding.
  await engine.forget?.("reused-native-1", { cleanupId: "clean-op-1" });
  expect(deleteCalls).toEqual(["reused-native-1", "reused-native-1"]);
  expect(await readApplicationSessionBinding(metadata, "alice", "reused-native-1")).toBeNull();
  expect(await readApplicationSessionDeleteReceipt(metadata, "alice", "clean-op-1")).toMatchObject({
    status: "confirmed",
    bindingId: binding1!.bindingId,
  });

  // 2. Cross-operation & cross-purpose receipt isolation: cannot reuse clean-op-1 for another session or purpose.
  await expect(engine.forget?.("different-session", { cleanupId: "clean-op-1" })).rejects.toMatchObject({
    code: "conflict",
  });
  await expect(
    port.engine("alice", { runtimeId: "custom-codex" }, root, "bots").forget?.("reused-native-1", {
      cleanupId: "clean-op-1",
    }),
  ).rejects.toMatchObject({ code: "conflict" });

  // 3. Native session ID reuse: creating a brand-new session with the SAME ID "reused-native-1" gets a new bindingId.
  // A delayed stale retry of clean-op-1 returns via its confirmed receipt WITHOUT deleting the new binding or calling provider!
  const created2 = await engine.run(
    { prompt: "Second with reused ID", instructions: "Chat", tools: [], persistent: true },
    { signal: new AbortController().signal, started() {}, call: async () => ({ success: true, text: "ok" }) },
  );
  expect(created2.sessionId).toBe("reused-native-1");
  const binding2 = await readApplicationSessionBinding(metadata, "alice", "reused-native-1");
  expect(binding2?.bindingId).toBeDefined();
  expect(binding2?.bindingId).not.toBe(binding1!.bindingId);

  const callsBeforeStaleRetry = deleteCalls.length;
  await engine.forget?.("reused-native-1", { cleanupId: "clean-op-1" });
  expect(deleteCalls).toHaveLength(callsBeforeStaleRetry);
  expect((await readApplicationSessionBinding(metadata, "alice", "reused-native-1"))?.bindingId).toBe(
    binding2!.bindingId,
  );

  // 4. New cleanup operation clean-op-2 deletes the new binding2 and prunes expired confirmed receipts (48h old).
  const oldReceiptKey = appSessionDeleteReceiptKey("alice", "clean-op-expired");
  await metadata.transaction(async (tx) => {
    await tx.put(
      {
        id: oldReceiptKey,
        kind: "app-session-delete",
        owner: "alice",
        revision: 1,
        data: JSON.stringify({
          cleanupId: "clean-op-expired",
          owner: "alice",
          sessionId: "old-sess",
          runtimeId: "custom-codex",
          profileId: "custom-codex",
          purpose: "bot-chat",
          bindingId: "old-binding",
          status: "settled",
          updatedAt: currentNow - 48 * 60 * 60 * 1000,
        }),
        updatedAt: currentNow - 48 * 60 * 60 * 1000,
      },
      null,
    );
  });
  const customRuntime = await registry.require(alice, "custom-codex", "application");
  await forgetApplicationSession({
    metadata,
    owner: "alice",
    sessionId: "reused-native-1",
    explicitRuntimeId: "custom-codex",
    purpose: "bot-chat",
    scopeName: "bots",
    options: { cleanupId: "clean-op-2" },
    now: () => currentNow,
    verifyPrincipal: async () => {},
    requireRuntime: async () => customRuntime,
    isLegacyProfile: () => false,
    resolveEngine: () => ({
      id: "custom-codex",
      persistentSession: true,
      async forget(id) {
        deleteCalls.push(id);
      },
      run: async () => ({ sessionId: "unused", runId: "unused", status: "completed" }),
    }),
  });
  expect(deleteCalls).toHaveLength(callsBeforeStaleRetry + 1);
  expect(await readApplicationSessionBinding(metadata, "alice", "reused-native-1")).toBeNull();
  expect(await readApplicationSessionDeleteReceipt(metadata, "alice", "clean-op-2")).toMatchObject({
    status: "confirmed",
    bindingId: binding2!.bindingId,
  });
  expect(await readApplicationSessionDeleteReceipt(metadata, "alice", "clean-op-expired")).toBeNull();
});

test("B2-R6-01: unsettled confirmed receipts survive past 24h retention GC triggered by another deletion, then settle after SQLite reopen", async () => {
  const root = await temporaryDir("panda-b2-r6-01-");
  const harnessDb = join(root, "harness.sqlite");
  const botsDb = join(root, "bots.sqlite");
  const alice = { owner: "alice", administrator: true };

  let clockOffset = 0;
  const fakeNow = () => Date.now() + clockOffset;
  let sessionSeq = 0;
  const forgotten: string[] = [];
  let failCleanupRowId: string | null = null;
  let injectedFailure = false;

  const stubInfo: HarnessAgentInfo = {
    catalogPhase: "initialize",
    protocol: "codex/app-server",
    capabilities: {
      text: true,
      imageInput: false,
      fileInput: false,
      tools: true,
      permissions: true,
      permissionModes: ["ask", "always-approve"],
      load: true,
      models: true,
      imageGeneration: "unknown",
    },
    models: [{ id: "gpt-custom", name: "GPT Custom", isDefault: true, efforts: [] }],
    currentModel: "gpt-custom",
    commands: [],
  };

  const openStack = async (enableInjection: boolean) => {
    const rawProfiles = harnessProfiles(root, mockDriver, {
      PATH: process.env.PATH,
      PANDA_FORCE_APP_SERVER_MODE: "isolated",
      PANDA_FORCE_HARNESS_PROFILES: "[]",
      PANDA_FORCE_CODEX_HARNESS_PROFILES: JSON.stringify([
        { id: "custom-codex", name: "Custom Codex Socket", socketPath: join(root, "custom-codex.sock") },
      ]),
    });
    const profiles = rawProfiles.map((profile) =>
      profile.id === "custom-codex"
        ? {
            ...profile,
            applicationEngine: () => ({
              id: "custom-codex",
              persistentSession: true,
              async forget(id: string) {
                forgotten.push(id);
              },
              async run(
                input: { sessionId?: string },
                callbacks: {
                  session?(id: string): void | Promise<void>;
                  started(scope: { sessionId: string; runId: string }): void | Promise<void>;
                  call(call: {
                    sessionId: string;
                    runId: string;
                    callId: string;
                    name: string;
                    arguments: Record<string, unknown>;
                  }): Promise<unknown>;
                },
              ) {
                const assigned = input.sessionId || `r6-01-sess-${++sessionSeq}`;
                const scope = { sessionId: assigned, runId: randomUUID() };
                await callbacks.session?.(assigned);
                await callbacks.started(scope);
                await callbacks.call({
                  ...scope,
                  callId: randomUUID(),
                  name: "panda_bot_chat_reply",
                  arguments: { text: "Reply" },
                });
                return { ...scope, status: "completed" as const };
              },
            }),
            factory: {
              create: async (): Promise<HarnessAgent> => ({
                initialize: async () => stubInfo,
                create: async (cwd) => ({ id: "custom-native", cwd, info: stubInfo }),
                load: async (id, cwd) => ({ id, cwd, info: stubInfo }),
                prompt: async () => ({ stopReason: "complete" }),
                cancel: async () => {},
                respondPermission: async () => {},
                close: async () => {},
              }),
            },
          }
        : profile,
    );

    const metadata = new SQLiteHarnessMetadata(harnessDb);
    const registry = new HarnessRegistry(metadata, profiles);
    await registry.initialize();
    const port = applicationRuntimes({
      registry,
      scratchRoot: join(root, "scratch"),
      principal: async () => alice,
      now: fakeNow,
      codex: () => ({
        id: "codex",
        persistentSession: true,
        forget: async () => {},
        run: async (_input, callbacks) => {
          const scope = { sessionId: "unused", runId: randomUUID() };
          await callbacks.started(scope);
          return { ...scope, status: "completed" };
        },
      }),
    });

    const store = new BotStore(botsDb);
    const originalBatch = store.workspace.batch.bind(store.workspace);
    if (enableInjection) {
      store.workspace.batch = async (owner, mutation) => {
        if (
          !injectedFailure &&
          failCleanupRowId &&
          mutation.puts?.some(
            (p) =>
              p.kind === "cleanup" && p.id === failCleanupRowId && (p.data as { phase?: string }).phase === "settling",
          )
        ) {
          injectedFailure = true;
          throw new Error("Simulated write-back error on first cleanup");
        }
        return originalBatch(owner, mutation);
      };
    }
    const service = new BotChatService(store);
    const worker = new BotChatWorker(
      store,
      (b) => port.engine(b.owner, b, root, "bot-chat"),
      () => root,
      undefined,
      fakeNow,
    );
    return { metadata, registry, port, store, service, worker };
  };

  let stopped = false;
  const first = await openStack(true);
  let closedFirst = false;
  cleanups.push(async () => {
    stopped = true;
    if (!closedFirst) {
      await first.worker.close();
      first.store.close();
      first.metadata.close();
    }
  });

  // Seed an already-settled receipt from the past so we prove GC DOES prune settled expired receipts.
  const settledOldKey = appSessionDeleteReceiptKey("alice", "already-settled-old");
  const initialTimestamp = fakeNow();
  await first.metadata.transaction(async (tx) => {
    await tx.put(
      {
        id: settledOldKey,
        kind: "app-session-delete",
        owner: "alice",
        revision: 1,
        data: JSON.stringify({
          cleanupId: "already-settled-old",
          owner: "alice",
          sessionId: "old-settled-sess",
          runtimeId: "custom-codex",
          profileId: "custom-codex",
          purpose: "bot-chat",
          bindingId: "old-bind",
          status: "settled",
          updatedAt: initialTimestamp,
        }),
        updatedAt: initialTimestamp,
      },
      null,
    );
  });

  // Bot 1: create session, clear -> provider deletes once, queue write-back fails (receipt stays confirmed, NOT settled).
  const bot1 = first.store.createBot("alice", {
    name: "Bot 1",
    code: "r6-01-bot-1",
    runtimeId: "custom-codex",
    model: "gpt-custom",
  });
  await first.service.send("alice", bot1.id, { requestId: randomUUID(), generation: 1, text: "Hello 1" });
  await first.worker.tick();
  for (let i = 0; i < 200; i++) {
    if (stopped) throw new Error("Stopped");
    if (!(await first.service.snapshot("alice", bot1.id)).busy) break;
    await Bun.sleep(10);
  }
  await first.service.clear("alice", bot1.id, { requestId: randomUUID(), generation: 1 });
  const queued1 = (await first.store.workspace.list("alice", "cleanup", { botId: bot1.id, limit: 20 })).find(
    (r) => (r.data as { type?: string }).type === "engine",
  )!;
  failCleanupRowId = queued1.id;
  await first.worker.tick();
  let cleanup1Id: string | undefined;
  for (let i = 0; i < 100; i++) {
    if (stopped) throw new Error("Stopped");
    const row = (await first.store.workspace.list("alice", "cleanup", { botId: bot1.id, limit: 20 })).find(
      (r) => r.id === queued1.id,
    );
    if (row && row.state === "pending" && (row.data as { attempts?: number }).attempts === 1) {
      cleanup1Id = (row.data as { cleanupId?: string }).cleanupId;
      break;
    }
    await Bun.sleep(10);
  }
  expect(cleanup1Id).toBeDefined();
  expect(await readApplicationSessionDeleteReceipt(first.metadata, "alice", cleanup1Id!)).toMatchObject({
    status: "confirmed",
  });

  // Advance clock by 26 hours (> 24h retention), keep bot1's cleanup unsettled (due later), and complete a SECOND
  // Bot deletion for the same owner so GC runs while bot1's receipt is still confirmed & unsettled!
  clockOffset += 26 * 60 * 60 * 1000;
  const unsettledRow = (await first.store.workspace.list("alice", "cleanup", { botId: bot1.id, limit: 20 })).find(
    (r) => r.id === queued1.id,
  )!;
  await first.store.workspace.batch("alice", {
    checks: [{ kind: unsettledRow.kind, id: unsettledRow.id, version: unsettledRow.version }],
    puts: [
      {
        kind: unsettledRow.kind,
        id: unsettledRow.id,
        botId: unsettledRow.botId,
        state: "pending",
        dueAt: fakeNow() + 3_600_000,
        expiresAt: unsettledRow.expiresAt,
        data: unsettledRow.data,
      },
    ],
  });
  const bot2 = first.store.createBot("alice", {
    name: "Bot 2",
    code: "r6-01-bot-2",
    runtimeId: "custom-codex",
    model: "gpt-custom",
  });
  await first.service.send("alice", bot2.id, { requestId: randomUUID(), generation: 1, text: "Hello 2" });
  await first.worker.tick();
  for (let i = 0; i < 200; i++) {
    if (stopped) throw new Error("Stopped");
    if (!(await first.service.snapshot("alice", bot2.id)).busy) break;
    await Bun.sleep(10);
  }
  await first.service.clear("alice", bot2.id, { requestId: randomUUID(), generation: 1 });
  const queued2 = (await first.store.workspace.list("alice", "cleanup", { botId: bot2.id, limit: 20 })).find(
    (r) => (r.data as { type?: string }).type === "engine",
  )!;
  await first.worker.tick();
  for (let i = 0; i < 100; i++) {
    if (stopped) throw new Error("Stopped");
    const rows = await first.store.workspace.list("alice", "cleanup", { botId: bot2.id, limit: 20 });
    if (!rows.some((r) => r.id === queued2.id)) break;
    await Bun.sleep(10);
  }

  // Expired settled receipt WAS pruned; unsettled confirmed receipt from 26h ago MUST STILL EXIST!
  expect(await readApplicationSessionDeleteReceipt(first.metadata, "alice", "already-settled-old")).toBeNull();
  expect(await readApplicationSessionDeleteReceipt(first.metadata, "alice", cleanup1Id!)).toMatchObject({
    status: "confirmed",
  });

  // Close & reopen both SQLite DBs -> bot1 cleanup settles cleanly with ZERO extra provider calls for session 1!
  await first.worker.close();
  first.store.close();
  first.metadata.close();
  closedFirst = true;

  const second = await openStack(false);
  cleanups.push(async () => {
    await second.worker.close();
    second.store.close();
    second.metadata.close();
  });
  const reopened1 = (await second.store.workspace.list("alice", "cleanup", { botId: bot1.id, limit: 20 })).find(
    (r) => r.id === queued1.id,
  )!;
  await second.store.workspace.batch("alice", {
    checks: [{ kind: reopened1.kind, id: reopened1.id, version: reopened1.version }],
    puts: [
      {
        kind: reopened1.kind,
        id: reopened1.id,
        botId: reopened1.botId,
        state: "pending",
        dueAt: 0,
        expiresAt: reopened1.expiresAt,
        data: reopened1.data,
      },
    ],
  });
  await second.worker.tick();
  for (let i = 0; i < 100; i++) {
    if (stopped) throw new Error("Stopped");
    const rows = await second.store.workspace.list("alice", "cleanup", { botId: bot1.id, limit: 20 });
    if (!rows.some((r) => r.id === queued1.id)) break;
    await Bun.sleep(10);
  }
  expect(
    (await second.store.workspace.list("alice", "cleanup", { botId: bot1.id, limit: 20 })).some(
      (r) => r.id === queued1.id,
    ),
  ).toBe(false);
  expect(forgotten.filter((id) => id === "r6-01-sess-1")).toHaveLength(1);
  expect(await readApplicationSessionDeleteReceipt(second.metadata, "alice", cleanup1Id!)).toMatchObject({
    status: "settled",
  });
});

test("B2-R6-02a: non-idempotent adapter never receives concurrent or duplicate deletes when a second BotChatWorker takes over after lease expiry", async () => {
  const root = await temporaryDir("panda-b2-r6-02a-");
  const harnessDb = join(root, "harness.sqlite");
  const botsDb = join(root, "bots.sqlite");
  const alice = { owner: "alice", administrator: true };

  let clockOffset = 0;
  const fakeNow = () => Date.now() + clockOffset;
  let activeDeletes = 0;
  let peakDeletes = 0;
  let totalDeletes = 0;
  let releaseFirstDelete!: () => void;
  let firstDeleteEntered!: () => void;
  const firstEntered = new Promise<void>((resolve) => {
    firstDeleteEntered = resolve;
  });
  const firstGate = new Promise<void>((resolve) => {
    releaseFirstDelete = resolve;
  });

  const stubInfo: HarnessAgentInfo = {
    catalogPhase: "initialize",
    protocol: "acp/1",
    capabilities: {
      text: true,
      imageInput: false,
      fileInput: false,
      tools: true,
      permissions: true,
      permissionModes: ["ask", "always-approve"],
      load: true,
      models: true,
      imageGeneration: "unknown",
    },
    models: [{ id: "non-idem-model", name: "Non Idem", isDefault: true, efforts: [] }],
    currentModel: "non-idem-model",
    commands: [],
  };

  const makeWorkerStack = async () => {
    const baseProfiles = harnessProfiles(root, mockDriver, {
      PATH: process.env.PATH,
      PANDA_FORCE_APP_SERVER_MODE: "isolated",
      PANDA_FORCE_HARNESS_PROFILES: "[]",
    });
    const nonIdemProfile = {
      id: "non-idem-runtime",
      name: "Non Idempotent Runtime",
      kind: "acme-acp",
      deployment: "local" as const,
      connectionSource: "process" as const,
      applicationScopes: ["bots"] as const,
      applicationEngine: () => ({
        id: "non-idem-runtime",
        persistentSession: true,
        // Neither idempotentForget nor verifySessionAbsent declared.
        async forget() {
          totalDeletes += 1;
          activeDeletes += 1;
          peakDeletes = Math.max(peakDeletes, activeDeletes);
          if (totalDeletes === 1) {
            firstDeleteEntered();
            await firstGate;
          }
          activeDeletes -= 1;
        },
        async run(
          input: { sessionId?: string },
          callbacks: {
            session?(id: string): void | Promise<void>;
            started(scope: { sessionId: string; runId: string }): void | Promise<void>;
            call(call: {
              sessionId: string;
              runId: string;
              callId: string;
              name: string;
              arguments: Record<string, unknown>;
            }): Promise<unknown>;
          },
        ) {
          const assigned = input.sessionId || "non-idem-sess-1";
          const scope = { sessionId: assigned, runId: randomUUID() };
          await callbacks.session?.(assigned);
          await callbacks.started(scope);
          await callbacks.call({
            ...scope,
            callId: randomUUID(),
            name: "panda_bot_chat_reply",
            arguments: { text: "Reply" },
          });
          return { ...scope, status: "completed" as const };
        },
      }),
      factory: {
        create: async (): Promise<HarnessAgent> => ({
          initialize: async () => stubInfo,
          create: async (cwd) => ({ id: "ni-native", cwd, info: stubInfo }),
          load: async (id, cwd) => ({ id, cwd, info: stubInfo }),
          prompt: async () => ({ stopReason: "complete" }),
          cancel: async () => {},
          respondPermission: async () => {},
          close: async () => {},
        }),
      },
    };
    const metadata = new SQLiteHarnessMetadata(harnessDb);
    const registry = new HarnessRegistry(metadata, [...baseProfiles, nonIdemProfile]);
    await registry.initialize();
    const port = applicationRuntimes({
      registry,
      scratchRoot: join(root, "scratch"),
      principal: async () => alice,
      now: fakeNow,
      codex: () => ({
        id: "codex",
        persistentSession: true,
        forget: async () => {},
        run: async (_input, callbacks) => {
          const scope = { sessionId: "unused", runId: randomUUID() };
          await callbacks.started(scope);
          return { ...scope, status: "completed" };
        },
      }),
    });
    const store = new BotStore(botsDb);
    const service = new BotChatService(store);
    const worker = new BotChatWorker(
      store,
      (b) => port.engine(b.owner, b, root, "bot-chat"),
      () => root,
      undefined,
      fakeNow,
    );
    cleanups.push(async () => {
      await worker.close();
      store.close();
      metadata.close();
    });
    return { metadata, store, service, worker };
  };

  let stopped = false;
  cleanups.push(() => {
    stopped = true;
    releaseFirstDelete?.();
  });

  const worker1 = await makeWorkerStack();
  const worker2 = await makeWorkerStack();

  const bot = worker1.store.createBot("alice", {
    name: "Dual Worker Bot",
    code: "dual-worker-bot",
    runtimeId: "non-idem-runtime",
    model: "non-idem-model",
  });
  await worker1.service.send("alice", bot.id, { requestId: randomUUID(), generation: 1, text: "Hi" });
  await worker1.worker.tick();
  for (let i = 0; i < 200; i++) {
    if (stopped) throw new Error("Stopped");
    if (!(await worker1.service.snapshot("alice", bot.id)).busy) break;
    await Bun.sleep(10);
  }
  await worker1.service.clear("alice", bot.id, { requestId: randomUUID(), generation: 1 });
  const queued = (await worker1.store.workspace.list("alice", "cleanup", { botId: bot.id, limit: 20 })).find(
    (r) => (r.data as { type?: string }).type === "engine",
  )!;

  // Worker 1 claims and hangs inside provider forget().
  void worker1.worker.tick();
  await firstEntered;
  expect(totalDeletes).toBe(1);
  expect(peakDeletes).toBe(1);

  // Advance clock past 30s lease expiry; Worker 2 takes over the SAME cleanup row & cleanupId.
  clockOffset += 35_000;
  await worker2.worker.tick();
  for (let i = 0; i < 100; i++) {
    if (stopped) throw new Error("Stopped");
    const row = (await worker2.store.workspace.list("alice", "cleanup", { botId: bot.id, limit: 20 })).find(
      (r) => r.id === queued.id,
    );
    if (row && row.state === "pending" && (row.data as { waitAttempts?: number }).waitAttempts === 1) break;
    await Bun.sleep(10);
  }

  // Worker 2 MUST NOT issue a second native delete while first is in flight / uncertain.
  expect(totalDeletes).toBe(1);
  expect(peakDeletes).toBe(1);

  // Release Worker 1's hanging delete -> confirms receipt & removes binding; Worker 2 then settles queue with 0 extra deletes!
  releaseFirstDelete();
  for (let i = 0; i < 100; i++) {
    if (stopped) throw new Error("Stopped");
    if ((await worker1.metadata.list("app-session", "alice")).length === 0) break;
    await Bun.sleep(10);
  }
  clockOffset += 10_000;
  await worker2.worker.tick();
  for (let i = 0; i < 100; i++) {
    if (stopped) throw new Error("Stopped");
    const rows = await worker2.store.workspace.list("alice", "cleanup", { botId: bot.id, limit: 20 });
    if (!rows.some((r) => r.id === queued.id)) break;
    await Bun.sleep(10);
  }

  expect(
    (await worker2.store.workspace.list("alice", "cleanup", { botId: bot.id, limit: 20 })).some(
      (r) => r.id === queued.id,
    ),
  ).toBe(false);
  expect(totalDeletes).toBe(1);
  expect(peakDeletes).toBe(1);
});

test("B2-R6-02b: idempotent adapters receive the same cleanupId on takeover with one remote delete, and verifySessionAbsent recovers remote-deleted sessions without replaying delete", async () => {
  const root = await temporaryDir("panda-b2-r6-02b-");
  const alice = { owner: "alice", administrator: true };

  let fakeNow = 40_000_000_000;
  const seenCleanupIds: Array<string | undefined> = [];
  const effectiveRemoteDeletes = new Set<string>();
  let releaseFirstIdem!: () => void;
  let firstIdemEntered!: () => void;
  const firstEntered = new Promise<void>((resolve) => {
    firstIdemEntered = resolve;
  });
  const firstGate = new Promise<void>((resolve) => {
    releaseFirstIdem = resolve;
  });
  let idemCallCount = 0;

  // Verify-capable non-idempotent adapter state:
  const verifyRemoteSessions = new Set<string>();
  let verifyDeleteCalls = 0;
  let verifyCheckCalls = 0;

  const stubInfo: HarnessAgentInfo = {
    catalogPhase: "initialize",
    protocol: "acp/1",
    capabilities: {
      text: true,
      imageInput: false,
      fileInput: false,
      tools: true,
      permissions: true,
      permissionModes: ["ask", "always-approve"],
      load: true,
      models: true,
      imageGeneration: "unknown",
    },
    models: [{ id: "r6-model", name: "R6 Model", isDefault: true, efforts: [] }],
    currentModel: "r6-model",
    commands: [],
  };

  const baseProfiles = harnessProfiles(root, mockDriver, {
    PATH: process.env.PATH,
    PANDA_FORCE_APP_SERVER_MODE: "isolated",
    PANDA_FORCE_HARNESS_PROFILES: "[]",
  });
  const idemProfile = {
    id: "idem-runtime",
    name: "Idempotent Runtime",
    kind: "acme-acp",
    deployment: "local" as const,
    connectionSource: "process" as const,
    applicationScopes: ["bots"] as const,
    applicationEngine: () => ({
      id: "idem-runtime",
      persistentSession: true,
      idempotentForget: true,
      async forget(id: string, opts?: { cleanupId?: string }) {
        idemCallCount += 1;
        seenCleanupIds.push(opts?.cleanupId);
        // Provider deduplicates on cleanupId so remote sees exactly one effective deletion.
        effectiveRemoteDeletes.add(`${opts?.cleanupId ?? id}:${id}`);
        if (idemCallCount === 1) {
          firstIdemEntered();
          await firstGate;
        }
      },
      async run(
        input: { sessionId?: string },
        callbacks: {
          session?(id: string): void | Promise<void>;
          started(scope: { sessionId: string; runId: string }): void | Promise<void>;
        },
      ) {
        const assigned = input.sessionId || "idem-sess-1";
        const scope = { sessionId: assigned, runId: randomUUID() };
        await callbacks.session?.(assigned);
        await callbacks.started(scope);
        return { ...scope, status: "completed" as const };
      },
    }),
    factory: {
      create: async (): Promise<HarnessAgent> => ({
        initialize: async () => stubInfo,
        create: async (cwd) => ({ id: "idem-native", cwd, info: stubInfo }),
        load: async (id, cwd) => ({ id, cwd, info: stubInfo }),
        prompt: async () => ({ stopReason: "complete" }),
        cancel: async () => {},
        respondPermission: async () => {},
        close: async () => {},
      }),
    },
  };
  const verifyProfile = {
    id: "verify-runtime",
    name: "Verify Runtime",
    kind: "acme-acp",
    deployment: "local" as const,
    connectionSource: "process" as const,
    applicationScopes: ["bots"] as const,
    applicationEngine: () => ({
      id: "verify-runtime",
      persistentSession: true,
      // Not idempotentForget, but supports verifySessionAbsent!
      async verifySessionAbsent(id: string) {
        verifyCheckCalls += 1;
        return verifyRemoteSessions.has(id) ? ("present" as const) : ("absent" as const);
      },
      async forget(id: string) {
        verifyDeleteCalls += 1;
        // Remote deletes the session, then transport fails before replying to caller.
        verifyRemoteSessions.delete(id);
        throw new Error("Connection reset after remote delete");
      },
      async run(
        input: { sessionId?: string },
        callbacks: {
          session?(id: string): void | Promise<void>;
          started(scope: { sessionId: string; runId: string }): void | Promise<void>;
        },
      ) {
        const assigned = input.sessionId || "verify-sess-1";
        verifyRemoteSessions.add(assigned);
        const scope = { sessionId: assigned, runId: randomUUID() };
        await callbacks.session?.(assigned);
        await callbacks.started(scope);
        return { ...scope, status: "completed" as const };
      },
    }),
    factory: {
      create: async (): Promise<HarnessAgent> => ({
        initialize: async () => stubInfo,
        create: async (cwd) => ({ id: "verify-native", cwd, info: stubInfo }),
        load: async (id, cwd) => ({ id, cwd, info: stubInfo }),
        prompt: async () => ({ stopReason: "complete" }),
        cancel: async () => {},
        respondPermission: async () => {},
        close: async () => {},
      }),
    },
  };

  const metadata = new SQLiteHarnessMetadata(join(root, "r6-02b.sqlite"));
  cleanups.push(() => {
    releaseFirstIdem?.();
    metadata.close();
  });
  const registry = new HarnessRegistry(metadata, [...baseProfiles, idemProfile, verifyProfile]);
  await registry.initialize();
  const port = applicationRuntimes({
    registry,
    scratchRoot: join(root, "scratch"),
    principal: async () => alice,
    now: () => fakeNow,
    codex: () => ({
      id: "codex",
      persistentSession: true,
      forget: async () => {},
      run: async (_input, callbacks) => {
        const scope = { sessionId: "unused", runId: randomUUID() };
        await callbacks.started(scope);
        return { ...scope, status: "completed" };
      },
    }),
  });

  // Part 1: Idempotent takeover passes identical cleanupId end-to-end and executes one effective remote deletion.
  const idemEngine = port.engine("alice", { runtimeId: "idem-runtime" }, root, "bot-chat");
  await idemEngine.run(
    { prompt: "Start", instructions: "Chat", tools: [], persistent: true },
    { signal: new AbortController().signal, started() {}, call: async () => ({ success: true, text: "ok" }) },
  );
  const attempt1 = idemEngine.forget!("idem-sess-1", {
    cleanupId: "idem-clean-1",
    lease: "lease-1",
    leaseUntil: fakeNow + 30_000,
  });
  await firstEntered;
  // While lease-1 is still unexpired, a second worker is blocked by live lease fence.
  await expect(
    idemEngine.forget!("idem-sess-1", {
      cleanupId: "idem-clean-1",
      lease: "lease-2",
      leaseUntil: fakeNow + 40_000,
    }),
  ).rejects.toMatchObject({ code: "conflict" });
  expect(seenCleanupIds).toEqual(["idem-clean-1"]);

  // After lease-1 expires, lease-2 takes over using the SAME cleanupId -> remote deduplicates to 1 effective deletion!
  fakeNow += 35_000;
  await idemEngine.forget!("idem-sess-1", {
    cleanupId: "idem-clean-1",
    lease: "lease-2",
    leaseUntil: fakeNow + 30_000,
  });
  releaseFirstIdem();
  await attempt1;
  expect(seenCleanupIds).toEqual(["idem-clean-1", "idem-clean-1"]);
  expect(effectiveRemoteDeletes.size).toBe(1);
  expect(await readApplicationSessionDeleteReceipt(metadata, "alice", "idem-clean-1")).toMatchObject({
    status: "confirmed",
  });

  // Part 2: verifySessionAbsent recovers remote-deleted session after local timeout WITHOUT replaying forget().
  const verifyEngine = port.engine("alice", { runtimeId: "verify-runtime" }, root, "bot-chat");
  await verifyEngine.run(
    { prompt: "Start verify", instructions: "Chat", tools: [], persistent: true },
    { signal: new AbortController().signal, started() {}, call: async () => ({ success: true, text: "ok" }) },
  );
  await expect(
    verifyEngine.forget!("verify-sess-1", { cleanupId: "verify-clean-1", lease: "v-lease-1" }),
  ).rejects.toThrow("Connection reset");
  expect(verifyDeleteCalls).toBe(1);
  expect(verifyRemoteSessions.has("verify-sess-1")).toBe(false);

  // Retry queries verifySessionAbsent -> receives "absent" -> confirms & removes binding with ZERO replay of forget()!
  await verifyEngine.forget!("verify-sess-1", { cleanupId: "verify-clean-1", lease: "v-lease-2" });
  expect(verifyCheckCalls).toBe(1);
  expect(verifyDeleteCalls).toBe(1);
  expect(await readApplicationSessionBinding(metadata, "alice", "verify-sess-1")).toBeNull();
  expect(await readApplicationSessionDeleteReceipt(metadata, "alice", "verify-clean-1")).toMatchObject({
    status: "confirmed",
  });
});

test("B2-R6-03: already-confirmed receipt settles local queue even after disabling botEnabled or runtime, while new/pending deletes remain blocked", async () => {
  const root = await temporaryDir("panda-b2-r6-03-");
  const harnessDb = join(root, "harness.sqlite");
  const botsDb = join(root, "bots.sqlite");
  const alice = { owner: "alice", administrator: true };
  const bob = { owner: "bob", administrator: false };

  const forgotten: string[] = [];
  let failCleanupRowId: string | null = null;
  let injectedFailure = false;

  const stubInfo: HarnessAgentInfo = {
    catalogPhase: "initialize",
    protocol: "codex/app-server",
    capabilities: {
      text: true,
      imageInput: false,
      fileInput: false,
      tools: true,
      permissions: true,
      permissionModes: ["ask", "always-approve"],
      load: true,
      models: true,
      imageGeneration: "unknown",
    },
    models: [{ id: "gpt-custom", name: "GPT Custom", isDefault: true, efforts: [] }],
    currentModel: "gpt-custom",
    commands: [],
  };

  const openStack = async (enableInjection: boolean) => {
    const rawProfiles = harnessProfiles(root, mockDriver, {
      PATH: process.env.PATH,
      PANDA_FORCE_APP_SERVER_MODE: "isolated",
      PANDA_FORCE_HARNESS_PROFILES: "[]",
      PANDA_FORCE_CODEX_HARNESS_PROFILES: JSON.stringify([
        { id: "custom-codex", name: "Custom Codex Socket", socketPath: join(root, "custom-codex.sock") },
      ]),
    });
    const profiles = rawProfiles.map((profile) =>
      profile.id === "custom-codex"
        ? {
            ...profile,
            applicationEngine: () => ({
              id: "custom-codex",
              persistentSession: true,
              async forget(id: string) {
                forgotten.push(id);
              },
              async run(
                input: { sessionId?: string },
                callbacks: {
                  session?(id: string): void | Promise<void>;
                  started(scope: { sessionId: string; runId: string }): void | Promise<void>;
                  call(call: {
                    sessionId: string;
                    runId: string;
                    callId: string;
                    name: string;
                    arguments: Record<string, unknown>;
                  }): Promise<unknown>;
                },
              ) {
                const assigned = input.sessionId || "r6-03-sess-1";
                const scope = { sessionId: assigned, runId: randomUUID() };
                await callbacks.session?.(assigned);
                await callbacks.started(scope);
                await callbacks.call({
                  ...scope,
                  callId: randomUUID(),
                  name: "panda_bot_chat_reply",
                  arguments: { text: "Reply" },
                });
                return { ...scope, status: "completed" as const };
              },
            }),
            factory: {
              create: async (): Promise<HarnessAgent> => ({
                initialize: async () => stubInfo,
                create: async (cwd) => ({ id: "custom-native", cwd, info: stubInfo }),
                load: async (id, cwd) => ({ id, cwd, info: stubInfo }),
                prompt: async () => ({ stopReason: "complete" }),
                cancel: async () => {},
                respondPermission: async () => {},
                close: async () => {},
              }),
            },
          }
        : profile,
    );

    const metadata = new SQLiteHarnessMetadata(harnessDb);
    const registry = new HarnessRegistry(metadata, profiles);
    await registry.initialize();
    const port = applicationRuntimes({
      registry,
      scratchRoot: join(root, "scratch"),
      principal: async (owner) => (owner === "alice" ? alice : bob),
      codex: () => ({
        id: "codex",
        persistentSession: true,
        forget: async () => {},
        run: async (_input, callbacks) => {
          const scope = { sessionId: "unused", runId: randomUUID() };
          await callbacks.started(scope);
          return { ...scope, status: "completed" };
        },
      }),
    });

    const store = new BotStore(botsDb);
    const originalBatch = store.workspace.batch.bind(store.workspace);
    if (enableInjection) {
      store.workspace.batch = async (owner, mutation) => {
        if (
          !injectedFailure &&
          failCleanupRowId &&
          mutation.puts?.some(
            (p) =>
              p.kind === "cleanup" && p.id === failCleanupRowId && (p.data as { phase?: string }).phase === "settling",
          )
        ) {
          injectedFailure = true;
          throw new Error("Simulated write-back failure before runtime disable");
        }
        return originalBatch(owner, mutation);
      };
    }
    const service = new BotChatService(store);
    const worker = new BotChatWorker(
      store,
      (b) => port.engine(b.owner, b, root, "bot-chat"),
      () => root,
    );
    return { metadata, registry, port, store, service, worker };
  };

  let stopped = false;
  const first = await openStack(true);
  let closedFirst = false;
  cleanups.push(async () => {
    stopped = true;
    if (!closedFirst) {
      await first.worker.close();
      first.store.close();
      first.metadata.close();
    }
  });

  const bot = first.store.createBot("alice", {
    name: "Disable After Confirm Bot",
    code: "r6-03-bot",
    runtimeId: "custom-codex",
    model: "gpt-custom",
  });
  await first.service.send("alice", bot.id, { requestId: randomUUID(), generation: 1, text: "Ping" });
  await first.worker.tick();
  for (let i = 0; i < 200; i++) {
    if (stopped) throw new Error("Stopped");
    if (!(await first.service.snapshot("alice", bot.id)).busy) break;
    await Bun.sleep(10);
  }
  await first.service.clear("alice", bot.id, { requestId: randomUUID(), generation: 1 });
  const queued = (await first.store.workspace.list("alice", "cleanup", { botId: bot.id, limit: 20 })).find(
    (r) => (r.data as { type?: string }).type === "engine",
  )!;
  failCleanupRowId = queued.id;
  await first.worker.tick();
  let cleanupId: string | undefined;
  for (let i = 0; i < 100; i++) {
    if (stopped) throw new Error("Stopped");
    const row = (await first.store.workspace.list("alice", "cleanup", { botId: bot.id, limit: 20 })).find(
      (r) => r.id === queued.id,
    );
    if (row && row.state === "pending" && (row.data as { attempts?: number }).attempts === 1) {
      cleanupId = (row.data as { cleanupId?: string }).cleanupId;
      break;
    }
    await Bun.sleep(10);
  }
  expect(forgotten).toEqual(["r6-03-sess-1"]);
  expect(cleanupId).toBeDefined();

  // Close & reopen BOTH SQLite DBs, then disable botEnabled AND disable the runtime completely!
  await first.worker.close();
  first.store.close();
  first.metadata.close();
  closedFirst = true;

  const second = await openStack(false);
  cleanups.push(async () => {
    await second.worker.close();
    second.store.close();
    second.metadata.close();
  });
  const rt1 = (await second.registry.catalog(alice)).runtimes.find((r) => r.id === "custom-codex")!;
  await second.registry.configure(alice, { ...rt1, botEnabled: false });
  const rt2 = (await second.registry.catalog(alice)).runtimes.find((r) => r.id === "custom-codex")!;
  await second.registry.setEnabled(alice, "custom-codex", rt2.revision, false);

  // Other owner or unconfirmed cleanup cannot bypass disabled runtime!
  await expect(
    second.port.engine("bob", { runtimeId: "custom-codex" }, root, "bot-chat").forget?.("r6-03-sess-1", {
      cleanupId,
    }),
  ).rejects.toMatchObject({ code: "notFound" });
  await expect(
    second.port.engine("alice", { runtimeId: "custom-codex" }, root, "bot-chat").forget?.("r6-03-sess-1", {
      cleanupId: "different-cleanup-id",
    }),
  ).rejects.toMatchObject({ code: "notFound" });

  // Reschedule original task -> settles cleanly via confirmed receipt with ZERO additional provider calls!
  const reopened = (await second.store.workspace.list("alice", "cleanup", { botId: bot.id, limit: 20 })).find(
    (r) => r.id === queued.id,
  )!;
  await second.store.workspace.batch("alice", {
    checks: [{ kind: reopened.kind, id: reopened.id, version: reopened.version }],
    puts: [
      {
        kind: reopened.kind,
        id: reopened.id,
        botId: reopened.botId,
        state: "pending",
        dueAt: 0,
        expiresAt: reopened.expiresAt,
        data: reopened.data,
      },
    ],
  });
  await second.worker.tick();
  for (let i = 0; i < 100; i++) {
    if (stopped) throw new Error("Stopped");
    const rows = await second.store.workspace.list("alice", "cleanup", { botId: bot.id, limit: 20 });
    if (!rows.some((r) => r.id === queued.id)) break;
    await Bun.sleep(10);
  }

  expect(
    (await second.store.workspace.list("alice", "cleanup", { botId: bot.id, limit: 20 })).some(
      (r) => r.id === queued.id,
    ),
  ).toBe(false);
  expect(forgotten).toEqual(["r6-03-sess-1"]);
  expect(await readApplicationSessionDeleteReceipt(second.metadata, "alice", cleanupId!)).toMatchObject({
    status: "settled",
  });
});

async function verifyR7SettlementCrashRecovery(failStage: "mark_settling" | "acknowledge" | "remove_row") {
  const root = await temporaryDir(`panda-b2-r7-01-${failStage}-`);
  const harnessDb = join(root, "harness.sqlite");
  const botsDb = join(root, "bots.sqlite");
  const alice = { owner: "alice", administrator: true };

  let clockOffset = 0;
  const fakeNow = () => Date.now() + clockOffset;
  const forgotten: string[] = [];
  let targetCleanupRowId: string | null = null;
  let injected = false;
  let ackCalls = 0;

  const stubInfo: HarnessAgentInfo = {
    catalogPhase: "initialize",
    protocol: "codex/app-server",
    capabilities: {
      text: true,
      imageInput: false,
      fileInput: false,
      tools: true,
      permissions: true,
      permissionModes: ["ask", "always-approve"],
      load: true,
      models: true,
      imageGeneration: "unknown",
    },
    models: [{ id: "gpt-custom", name: "GPT Custom", isDefault: true, efforts: [] }],
    currentModel: "gpt-custom",
    commands: [],
  };

  const openStack = async (enableFault: boolean) => {
    const rawProfiles = harnessProfiles(root, mockDriver, {
      PATH: process.env.PATH,
      PANDA_FORCE_APP_SERVER_MODE: "isolated",
      PANDA_FORCE_HARNESS_PROFILES: "[]",
      PANDA_FORCE_CODEX_HARNESS_PROFILES: JSON.stringify([
        { id: "custom-codex", name: "Custom Codex Socket", socketPath: join(root, "custom-codex.sock") },
      ]),
    });
    const profiles = rawProfiles.map((profile) =>
      profile.id === "custom-codex"
        ? {
            ...profile,
            applicationEngine: () => ({
              id: "custom-codex",
              persistentSession: true,
              async forget(id: string) {
                forgotten.push(id);
              },
              async run(
                input: { sessionId?: string },
                callbacks: {
                  session?(id: string): void | Promise<void>;
                  started(scope: { sessionId: string; runId: string }): void | Promise<void>;
                  call(call: {
                    sessionId: string;
                    runId: string;
                    callId: string;
                    name: string;
                    arguments: Record<string, unknown>;
                  }): Promise<unknown>;
                },
              ) {
                const assigned = input.sessionId || `r7-01-sess-${failStage}`;
                const scope = { sessionId: assigned, runId: randomUUID() };
                await callbacks.session?.(assigned);
                await callbacks.started(scope);
                await callbacks.call({
                  ...scope,
                  callId: randomUUID(),
                  name: "panda_bot_chat_reply",
                  arguments: { text: "Reply" },
                });
                return { ...scope, status: "completed" as const };
              },
            }),
            factory: {
              create: async (): Promise<HarnessAgent> => ({
                initialize: async () => stubInfo,
                create: async (cwd) => ({ id: "custom-native", cwd, info: stubInfo }),
                load: async (id, cwd) => ({ id, cwd, info: stubInfo }),
                prompt: async () => ({ stopReason: "complete" }),
                cancel: async () => {},
                respondPermission: async () => {},
                close: async () => {},
              }),
            },
          }
        : profile,
    );

    const metadata = new SQLiteHarnessMetadata(harnessDb);
    const registry = new HarnessRegistry(metadata, profiles);
    await registry.initialize();
    const port = applicationRuntimes({
      registry,
      scratchRoot: join(root, "scratch"),
      principal: async () => alice,
      now: fakeNow,
      codex: () => ({
        id: "codex",
        persistentSession: true,
        forget: async () => {},
        run: async (_input, callbacks) => {
          const scope = { sessionId: "unused", runId: randomUUID() };
          await callbacks.started(scope);
          return { ...scope, status: "completed" };
        },
      }),
    });

    const store = new BotStore(botsDb);
    const originalBatch = store.workspace.batch.bind(store.workspace);
    if (enableFault && (failStage === "mark_settling" || failStage === "remove_row")) {
      store.workspace.batch = async (owner, mutation) => {
        const hitMarkSettling =
          failStage === "mark_settling" &&
          mutation.puts?.some(
            (p) =>
              p.kind === "cleanup" &&
              p.id === targetCleanupRowId &&
              (p.data as { phase?: string }).phase === "settling",
          );
        const hitRemoveRow =
          failStage === "remove_row" &&
          mutation.removes?.some((r) => r.kind === "cleanup" && r.id === targetCleanupRowId) &&
          !mutation.puts?.length;
        if (!injected && targetCleanupRowId && (hitMarkSettling || hitRemoveRow)) {
          injected = true;
          throw new Error(`Simulated failure at ${failStage}`);
        }
        return originalBatch(owner, mutation);
      };
    }
    const service = new BotChatService(store);
    const worker = new BotChatWorker(
      store,
      (b) => {
        const base = port.engine(b.owner, b, root, "bot-chat");
        if (!enableFault || failStage !== "acknowledge") return base;
        return {
          ...base,
          async acknowledgeForget(sessionId, cleanupId) {
            ackCalls += 1;
            if (!injected) {
              injected = true;
              throw new Error("Simulated acknowledgeForget storage failure");
            }
            return base.acknowledgeForget?.(sessionId, cleanupId);
          },
        };
      },
      () => root,
      undefined,
      fakeNow,
    );
    return { metadata, registry, port, store, service, worker };
  };

  let stopped = false;
  const first = await openStack(true);
  let closedFirst = false;
  cleanups.push(async () => {
    stopped = true;
    if (!closedFirst) {
      await first.worker.close();
      first.store.close();
      first.metadata.close();
    }
  });

  const bot = first.store.createBot("alice", {
    name: `R7-01 ${failStage}`,
    code: `r7-01-${failStage}`,
    runtimeId: "custom-codex",
    model: "gpt-custom",
  });
  await first.service.send("alice", bot.id, { requestId: randomUUID(), generation: 1, text: "Hi" });
  await first.worker.tick();
  for (let i = 0; i < 200; i++) {
    if (stopped) throw new Error("Stopped");
    if (!(await first.service.snapshot("alice", bot.id)).busy) break;
    await Bun.sleep(10);
  }
  await first.service.clear("alice", bot.id, { requestId: randomUUID(), generation: 1 });
  const queued = (await first.store.workspace.list("alice", "cleanup", { botId: bot.id, limit: 20 })).find(
    (r) => (r.data as { type?: string }).type === "engine",
  )!;
  targetCleanupRowId = queued.id;

  await first.worker.tick();
  let failedRow;
  for (let i = 0; i < 100; i++) {
    if (stopped) throw new Error("Stopped");
    const row = (await first.store.workspace.list("alice", "cleanup", { botId: bot.id, limit: 20 })).find(
      (r) => r.id === queued.id,
    );
    if (row && row.state === "pending" && (row.data as { attempts?: number }).attempts === 1) {
      failedRow = row;
      break;
    }
    await Bun.sleep(10);
  }
  expect(failedRow).toBeDefined();
  const cleanupId = (failedRow!.data as { cleanupId?: string }).cleanupId!;
  expect(forgotten).toEqual([`r7-01-sess-${failStage}`]);
  if (failStage === "acknowledge") {
    expect(ackCalls).toBe(1);
    expect((failedRow!.data as { phase?: string }).phase).toBe("settling");
    expect(await readApplicationSessionDeleteReceipt(first.metadata, "alice", cleanupId)).toMatchObject({
      status: "confirmed",
    });
  } else if (failStage === "remove_row") {
    expect((failedRow!.data as { phase?: string }).phase).toBe("settling");
    expect(await readApplicationSessionDeleteReceipt(first.metadata, "alice", cleanupId)).toMatchObject({
      status: "settled",
    });
  } else {
    expect((failedRow!.data as { phase?: string }).phase).toBeUndefined();
    expect(await readApplicationSessionDeleteReceipt(first.metadata, "alice", cleanupId)).toMatchObject({
      status: "confirmed",
    });
  }

  // Close & reopen BOTH SQLite DBs -> retry finishes cleanly with total provider deletes === 1 and receipt settled!
  await first.worker.close();
  first.store.close();
  first.metadata.close();
  closedFirst = true;

  const second = await openStack(false);
  cleanups.push(async () => {
    await second.worker.close();
    second.store.close();
    second.metadata.close();
  });
  clockOffset += 10_000;
  await second.worker.tick();
  for (let i = 0; i < 100; i++) {
    if (stopped) throw new Error("Stopped");
    const rows = await second.store.workspace.list("alice", "cleanup", { botId: bot.id, limit: 20 });
    if (!rows.some((r) => r.id === queued.id)) break;
    await Bun.sleep(10);
  }
  expect(
    (await second.store.workspace.list("alice", "cleanup", { botId: bot.id, limit: 20 })).some(
      (r) => r.id === queued.id,
    ),
  ).toBe(false);
  expect(forgotten).toEqual([`r7-01-sess-${failStage}`]);
  expect(await readApplicationSessionDeleteReceipt(second.metadata, "alice", cleanupId)).toMatchObject({
    status: "settled",
  });
}

test("B2-R7-01a: crash/failure while persisting settling phase recovers cleanly across reopen", async () => {
  await verifyR7SettlementCrashRecovery("mark_settling");
});

test("B2-R7-01b: failure during acknowledgeForget preserves settling queue row and settles receipt cleanly across reopen", async () => {
  await verifyR7SettlementCrashRecovery("acknowledge");
});

test("B2-R7-01c: failure removing final queue row after settled receipt recovers cleanly across reopen", async () => {
  await verifyR7SettlementCrashRecovery("remove_row");
});

test("B2-R7-02: waiting on a slow non-idempotent delete commits uncertain state, survives >8 takeover waits without blocking, and auto-settles when original delete finishes", async () => {
  const root = await temporaryDir("panda-b2-r7-02-");
  const harnessDb = join(root, "harness.sqlite");
  const botsDb = join(root, "bots.sqlite");
  const alice = { owner: "alice", administrator: true };

  let clockOffset = 0;
  const fakeNow = () => Date.now() + clockOffset;
  let totalDeletes = 0;
  let releaseFirstDelete!: () => void;
  let firstDeleteEntered!: () => void;
  const firstEntered = new Promise<void>((resolve) => {
    firstDeleteEntered = resolve;
  });
  const firstGate = new Promise<void>((resolve) => {
    releaseFirstDelete = resolve;
  });

  const stubInfo: HarnessAgentInfo = {
    catalogPhase: "initialize",
    protocol: "acp/1",
    capabilities: {
      text: true,
      imageInput: false,
      fileInput: false,
      tools: true,
      permissions: true,
      permissionModes: ["ask", "always-approve"],
      load: true,
      models: true,
      imageGeneration: "unknown",
    },
    models: [{ id: "slow-model", name: "Slow Model", isDefault: true, efforts: [] }],
    currentModel: "slow-model",
    commands: [],
  };

  const makeWorkerStack = async () => {
    const baseProfiles = harnessProfiles(root, mockDriver, {
      PATH: process.env.PATH,
      PANDA_FORCE_APP_SERVER_MODE: "isolated",
      PANDA_FORCE_HARNESS_PROFILES: "[]",
    });
    const slowProfile = {
      id: "slow-non-idem",
      name: "Slow Non-Idempotent",
      kind: "acme-acp",
      deployment: "local" as const,
      connectionSource: "process" as const,
      applicationScopes: ["bots"] as const,
      applicationEngine: () => ({
        id: "slow-non-idem",
        persistentSession: true,
        async forget() {
          totalDeletes += 1;
          if (totalDeletes === 1) {
            firstDeleteEntered();
            await firstGate;
          }
        },
        async run(
          input: { sessionId?: string },
          callbacks: {
            session?(id: string): void | Promise<void>;
            started(scope: { sessionId: string; runId: string }): void | Promise<void>;
            call(call: {
              sessionId: string;
              runId: string;
              callId: string;
              name: string;
              arguments: Record<string, unknown>;
            }): Promise<unknown>;
          },
        ) {
          const assigned = input.sessionId || "slow-sess-1";
          const scope = { sessionId: assigned, runId: randomUUID() };
          await callbacks.session?.(assigned);
          await callbacks.started(scope);
          await callbacks.call({
            ...scope,
            callId: randomUUID(),
            name: "panda_bot_chat_reply",
            arguments: { text: "Reply" },
          });
          return { ...scope, status: "completed" as const };
        },
      }),
      factory: {
        create: async (): Promise<HarnessAgent> => ({
          initialize: async () => stubInfo,
          create: async (cwd) => ({ id: "slow-native", cwd, info: stubInfo }),
          load: async (id, cwd) => ({ id, cwd, info: stubInfo }),
          prompt: async () => ({ stopReason: "complete" }),
          cancel: async () => {},
          respondPermission: async () => {},
          close: async () => {},
        }),
      },
    };
    const metadata = new SQLiteHarnessMetadata(harnessDb);
    const registry = new HarnessRegistry(metadata, [...baseProfiles, slowProfile]);
    await registry.initialize();
    const port = applicationRuntimes({
      registry,
      scratchRoot: join(root, "scratch"),
      principal: async () => alice,
      now: fakeNow,
      codex: () => ({
        id: "codex",
        persistentSession: true,
        forget: async () => {},
        run: async (_input, callbacks) => {
          const scope = { sessionId: "unused", runId: randomUUID() };
          await callbacks.started(scope);
          return { ...scope, status: "completed" };
        },
      }),
    });
    const store = new BotStore(botsDb);
    const service = new BotChatService(store);
    const worker = new BotChatWorker(
      store,
      (b) => port.engine(b.owner, b, root, "bot-chat"),
      () => root,
      undefined,
      fakeNow,
    );
    cleanups.push(async () => {
      await worker.close();
      store.close();
      metadata.close();
    });
    return { metadata, store, service, worker };
  };

  let stopped = false;
  cleanups.push(() => {
    stopped = true;
    releaseFirstDelete?.();
  });

  const worker1 = await makeWorkerStack();
  const worker2 = await makeWorkerStack();
  const bot = worker1.store.createBot("alice", {
    name: "Slow Bot",
    code: "r7-02-slow-bot",
    runtimeId: "slow-non-idem",
    model: "slow-model",
  });
  await worker1.service.send("alice", bot.id, { requestId: randomUUID(), generation: 1, text: "Ping" });
  await worker1.worker.tick();
  for (let i = 0; i < 200; i++) {
    if (stopped) throw new Error("Stopped");
    if (!(await worker1.service.snapshot("alice", bot.id)).busy) break;
    await Bun.sleep(10);
  }
  await worker1.service.clear("alice", bot.id, { requestId: randomUUID(), generation: 1 });
  const queued = (await worker1.store.workspace.list("alice", "cleanup", { botId: bot.id, limit: 20 })).find(
    (r) => (r.data as { type?: string }).type === "engine",
  )!;

  // Worker 1 hangs inside provider forget().
  void worker1.worker.tick();
  await firstEntered;
  expect(totalDeletes).toBe(1);

  // Advance clock across 9 consecutive takeover waits by Worker 2 (> old 8-attempt block limit!).
  let cleanupId: string | undefined;
  for (let attempt = 1; attempt <= 9; attempt++) {
    const current = (await worker2.store.workspace.list("alice", "cleanup", { botId: bot.id, limit: 20 })).find(
      (r) => r.id === queued.id,
    )!;
    const dueDelta = Math.max(0, (current.dueAt ?? fakeNow()) - fakeNow()) + 1_000;
    clockOffset += dueDelta;
    await worker2.worker.tick();
    for (let i = 0; i < 100; i++) {
      if (stopped) throw new Error("Stopped");
      const updated = (await worker2.store.workspace.list("alice", "cleanup", { botId: bot.id, limit: 20 })).find(
        (r) => r.id === queued.id,
      );
      if (
        updated &&
        updated.state === "pending" &&
        (updated.data as { waitAttempts?: number }).waitAttempts === attempt
      ) {
        cleanupId = (updated.data as { cleanupId?: string }).cleanupId;
        break;
      }
      await Bun.sleep(10);
    }
  }

  // After 9 waiting retries: row is STILL pending (never permanently blocked!), uncertain state was committed in SQLite,
  // and provider delete count is STILL strictly 1!
  const afterNine = (await worker2.store.workspace.list("alice", "cleanup", { botId: bot.id, limit: 20 })).find(
    (r) => r.id === queued.id,
  )!;
  expect(afterNine.state).toBe("pending");
  expect((afterNine.data as { waitAttempts?: number }).waitAttempts).toBe(9);
  expect((afterNine.data as { attempts?: number }).attempts).toBeUndefined();
  expect(totalDeletes).toBe(1);
  expect(await readApplicationSessionDeleteReceipt(worker2.metadata, "alice", cleanupId!)).toMatchObject({
    status: "pending",
    dispatchState: "uncertain",
  });

  // Now release Worker 1's late provider success -> queue settles automatically without manual unblock!
  releaseFirstDelete();
  for (let i = 0; i < 150; i++) {
    if (stopped) throw new Error("Stopped");
    const rows = await worker2.store.workspace.list("alice", "cleanup", { botId: bot.id, limit: 20 });
    if (!rows.some((r) => r.id === queued.id)) break;
    await Bun.sleep(10);
  }
  expect(
    (await worker2.store.workspace.list("alice", "cleanup", { botId: bot.id, limit: 20 })).some(
      (r) => r.id === queued.id,
    ),
  ).toBe(false);
  expect(totalDeletes).toBe(1);
  expect(await readApplicationSessionDeleteReceipt(worker2.metadata, "alice", cleanupId!)).toMatchObject({
    status: "settled",
  });
});

test("B2-R7-03: 20 older unsettled confirmed receipts never block bounded GC from pruning newer expired settled receipts", async () => {
  const root = await temporaryDir("panda-b2-r7-03-");
  const metadata = new SQLiteHarnessMetadata(join(root, "r7-03-gc.sqlite"));
  cleanups.push(() => metadata.close());

  const baseNow = 50_000_000_000;
  // Seed 20 older unsettled confirmed receipts (30 hours old).
  for (let i = 0; i < 20; i++) {
    const cleanupId = `unsettled-old-${i}`;
    const ts = baseNow - 30 * 60 * 60 * 1000 + i * 1000;
    await metadata.transaction(async (tx) => {
      await tx.put(
        {
          id: appSessionDeleteReceiptKey("alice", cleanupId),
          kind: "app-session-delete",
          owner: "alice",
          revision: 1,
          data: JSON.stringify({
            cleanupId,
            owner: "alice",
            sessionId: `sess-unsettled-${i}`,
            runtimeId: "custom-codex",
            profileId: "custom-codex",
            purpose: "bot-chat",
            bindingId: `bind-unsettled-${i}`,
            status: "confirmed",
            updatedAt: ts,
          }),
          updatedAt: ts,
        },
        null,
      );
    });
  }

  // Create and settle 4 slightly newer receipts (26 hours old) using the real acknowledgeApplicationSessionDeletion path.
  for (let i = 0; i < 4; i++) {
    const cleanupId = `settled-expired-${i}`;
    const ts = baseNow - 26 * 60 * 60 * 1000 + i * 1000;
    await metadata.transaction(async (tx) => {
      await tx.put(
        {
          id: appSessionDeleteReceiptKey("alice", cleanupId),
          kind: "app-session-delete",
          owner: "alice",
          revision: 1,
          data: JSON.stringify({
            cleanupId,
            owner: "alice",
            sessionId: `sess-settled-${i}`,
            runtimeId: "custom-codex",
            profileId: "custom-codex",
            purpose: "bot-chat",
            bindingId: `bind-settled-${i}`,
            status: "confirmed",
            updatedAt: ts,
          }),
          updatedAt: ts,
        },
        null,
      );
    });
    await acknowledgeApplicationSessionDeletion({
      metadata,
      owner: "alice",
      sessionId: `sess-settled-${i}`,
      cleanupId,
      explicitRuntimeId: "custom-codex",
      purpose: "bot-chat",
      now: () => ts,
      verifyPrincipal: async () => {},
    });
  }

  // Trigger ONE settlement at baseNow (26h after the 4 settled receipts, 30h after the 20 unsettled receipts).
  const triggerId = "settled-trigger-now";
  await metadata.transaction(async (tx) => {
    await tx.put(
      {
        id: appSessionDeleteReceiptKey("alice", triggerId),
        kind: "app-session-delete",
        owner: "alice",
        revision: 1,
        data: JSON.stringify({
          cleanupId: triggerId,
          owner: "alice",
          sessionId: "sess-trigger",
          runtimeId: "custom-codex",
          profileId: "custom-codex",
          purpose: "bot-chat",
          bindingId: "bind-trigger",
          status: "confirmed",
          updatedAt: baseNow,
        }),
        updatedAt: baseNow,
      },
      null,
    );
  });
  await acknowledgeApplicationSessionDeletion({
    metadata,
    owner: "alice",
    sessionId: "sess-trigger",
    cleanupId: triggerId,
    explicitRuntimeId: "custom-codex",
    purpose: "bot-chat",
    now: () => baseNow,
    verifyPrincipal: async () => {},
  });

  // All 20 unsettled confirmed receipts MUST remain; all 4 expired settled receipts MUST be pruned in that single pass!
  for (let i = 0; i < 20; i++) {
    expect(await readApplicationSessionDeleteReceipt(metadata, "alice", `unsettled-old-${i}`)).toMatchObject({
      status: "confirmed",
    });
  }
  for (let i = 0; i < 4; i++) {
    expect(await readApplicationSessionDeleteReceipt(metadata, "alice", `settled-expired-${i}`)).toBeNull();
  }
  expect(await readApplicationSessionDeleteReceipt(metadata, "alice", triggerId)).toMatchObject({
    status: "settled",
  });
});

test("B2-R8-01: stale worker paused before settling at version 2 cannot modify or remove a recreated cleanup row at version 2 with a different cleanupId", async () => {
  const root = await temporaryDir("panda-b2-r8-01-");
  const harnessDb = join(root, "harness.sqlite");
  const botsDb = join(root, "bots.sqlite");
  const alice = { owner: "alice", administrator: true };

  let clockOffset = 0;
  const fakeNow = () => Date.now() + clockOffset;
  const forgotten: string[] = [];

  let pauseWorker1Settling = false;
  let worker1PausedResolve!: () => void;
  const worker1Paused = new Promise<void>((resolve) => {
    worker1PausedResolve = resolve;
  });
  let releaseWorker1!: () => void;
  const worker1Gate = new Promise<void>((resolve) => {
    releaseWorker1 = resolve;
  });

  let pauseWorker3Forget = false;
  let worker3EnteredResolve!: () => void;
  const worker3Entered = new Promise<void>((resolve) => {
    worker3EnteredResolve = resolve;
  });
  let releaseWorker3!: () => void;
  const worker3Gate = new Promise<void>((resolve) => {
    releaseWorker3 = resolve;
  });
  let failWorker3Once = false;

  const stubInfo: HarnessAgentInfo = {
    catalogPhase: "initialize",
    protocol: "codex/app-server",
    capabilities: {
      text: true,
      imageInput: false,
      fileInput: false,
      tools: true,
      permissions: true,
      permissionModes: ["ask", "always-approve"],
      load: true,
      models: true,
      imageGeneration: "unknown",
    },
    models: [{ id: "gpt-custom", name: "GPT Custom", isDefault: true, efforts: [] }],
    currentModel: "gpt-custom",
    commands: [],
  };

  const rawProfiles = harnessProfiles(root, mockDriver, {
    PATH: process.env.PATH,
    PANDA_FORCE_APP_SERVER_MODE: "isolated",
    PANDA_FORCE_HARNESS_PROFILES: "[]",
    PANDA_FORCE_CODEX_HARNESS_PROFILES: JSON.stringify([
      { id: "custom-codex", name: "Custom Codex Socket", socketPath: join(root, "custom-codex.sock") },
    ]),
  });
  const profiles = rawProfiles.map((profile) =>
    profile.id === "custom-codex"
      ? {
          ...profile,
          applicationEngine: () => ({
            id: "custom-codex",
            persistentSession: true,
            async forget(id: string) {
              forgotten.push(id);
            },
            async run(
              input: { sessionId?: string },
              callbacks: {
                session?(id: string): void | Promise<void>;
                started(scope: { sessionId: string; runId: string }): void | Promise<void>;
                call(call: {
                  sessionId: string;
                  runId: string;
                  callId: string;
                  name: string;
                  arguments: Record<string, unknown>;
                }): Promise<unknown>;
              },
            ) {
              // Provider intentionally reuses the exact same native session ID across generations.
              const assigned = input.sessionId || "reused-r8-1";
              const scope = { sessionId: assigned, runId: randomUUID() };
              await callbacks.session?.(assigned);
              await callbacks.started(scope);
              await callbacks.call({
                ...scope,
                callId: randomUUID(),
                name: "panda_bot_chat_reply",
                arguments: { text: "Hello" },
              });
              return { ...scope, status: "completed" as const };
            },
          }),
          factory: {
            create: async (): Promise<HarnessAgent> => ({
              initialize: async () => stubInfo,
              create: async (cwd) => ({ id: "custom-native", cwd, info: stubInfo }),
              load: async (id, cwd) => ({ id, cwd, info: stubInfo }),
              prompt: async () => ({ stopReason: "complete" }),
              cancel: async () => {},
              respondPermission: async () => {},
              close: async () => {},
            }),
          },
        }
      : profile,
  );
  const sharedMetadata = new SQLiteHarnessMetadata(harnessDb);
  cleanups.push(() => sharedMetadata.close());
  const sharedRegistry = new HarnessRegistry(sharedMetadata, profiles);
  await sharedRegistry.initialize();

  const makeStack = (role: "worker1" | "worker2" | "worker3") => {
    const port = applicationRuntimes({
      registry: sharedRegistry,
      scratchRoot: join(root, "scratch"),
      principal: async () => alice,
      now: fakeNow,
      codex: () => ({
        id: "codex",
        persistentSession: true,
        forget: async () => {},
        run: async (_input, callbacks) => {
          const scope = { sessionId: "unused", runId: randomUUID() };
          await callbacks.started(scope);
          return { ...scope, status: "completed" };
        },
      }),
    });
    const store = new BotStore(botsDb);
    if (role === "worker1") {
      const originalBatch = store.workspace.batch.bind(store.workspace);
      store.workspace.batch = async (owner, mutation) => {
        if (
          pauseWorker1Settling &&
          mutation.puts?.some((p) => p.kind === "cleanup" && (p.data as { phase?: string }).phase === "settling")
        ) {
          pauseWorker1Settling = false;
          worker1PausedResolve();
          await worker1Gate;
        }
        return originalBatch(owner, mutation);
      };
    }
    const service = new BotChatService(store);
    const worker = new BotChatWorker(
      store,
      (b) => {
        const base = port.engine(b.owner, b, root, "bot-chat");
        if (role !== "worker3") return base;
        return {
          ...base,
          async forget(id, opts) {
            if (pauseWorker3Forget) {
              pauseWorker3Forget = false;
              worker3EnteredResolve();
              await worker3Gate;
            }
            if (failWorker3Once) {
              failWorker3Once = false;
              throw new Error("Simulated transient pre-dispatch failure on new session");
            }
            return base.forget?.(id, opts);
          },
        };
      },
      () => root,
      undefined,
      fakeNow,
    );
    cleanups.push(async () => {
      await worker.close();
      store.close();
    });
    return { metadata: sharedMetadata, store, service, worker };
  };

  let stopped = false;
  cleanups.push(() => {
    stopped = true;
    releaseWorker1?.();
    releaseWorker3?.();
  });

  const worker1 = makeStack("worker1");
  const worker2 = makeStack("worker2");
  const worker3 = makeStack("worker3");

  // 1. Create first session "reused-r8-1", clear, let worker1 delete on provider and pause right before writing settling (v2).
  const bot = worker1.store.createBot("alice", {
    name: "R8-01 Bot",
    code: "r8-01-bot",
    runtimeId: "custom-codex",
    model: "gpt-custom",
  });
  await worker1.service.send("alice", bot.id, { requestId: randomUUID(), generation: 1, text: "Gen 1" });
  await worker1.worker.tick();
  for (let i = 0; i < 200; i++) {
    if (stopped) throw new Error("Stopped");
    if (!(await worker1.service.snapshot("alice", bot.id)).busy) break;
    await Bun.sleep(5);
  }
  // Keep the reused legacy queue key while retaining each task's verified target generation.
  const reuseLegacyCleanupKey = async (store: BotStore) => {
    const rows = await store.workspace.list<{ type?: string }>("alice", "cleanup", { botId: bot.id });
    const row = rows.find((item) => item.data.type === "engine")!;
    const legacyId = bot.id + ":engine:reused-r8-1";
    expect(
      await store.workspace.batch("alice", {
        checks: [
          { kind: "cleanup", id: row.id, version: row.version },
          { kind: "cleanup", id: legacyId, version: null },
        ],
        removes: [{ kind: "cleanup", id: row.id }],
        puts: [
          {
            kind: "cleanup",
            id: legacyId,
            botId: bot.id,
            state: row.state,
            dueAt: row.dueAt,
            expiresAt: row.expiresAt,
            data: row.data,
          },
        ],
      }),
    ).toBe(true);
  };
  await worker1.service.clear("alice", bot.id, { requestId: randomUUID(), generation: 1 });
  await reuseLegacyCleanupKey(worker1.store);
  pauseWorker1Settling = true;
  void worker1.worker.tick();
  await worker1Paused;
  expect(forgotten).toEqual(["reused-r8-1"]);
  const row1 = (await worker2.store.workspace.list("alice", "cleanup", { botId: bot.id, limit: 20 })).find(
    (r) => (r.data as { type?: string }).type === "engine",
  )!;
  expect(row1.version).toBe(2);
  const cleanupId1 = (row1.data as { cleanupId?: string }).cleanupId!;
  expect(cleanupId1).toBeDefined();

  // 2. Lease expires -> worker2 settles & removes old cleanup row (cleanupId1).
  clockOffset += 35_000;
  await worker2.worker.tick();
  for (let i = 0; i < 100; i++) {
    if (stopped) throw new Error("Stopped");
    const rows = await worker2.store.workspace.list("alice", "cleanup", { botId: bot.id, limit: 20 });
    if (!rows.some((r) => (r.data as { type?: string }).type === "engine")) break;
    await Bun.sleep(5);
  }

  // 3. New chat session reuses the EXACT same native session ID "reused-r8-1"; clear queues same key at v1,
  // worker3 claims it to v2 with a DIFFERENT cleanupId2, pausing before provider delete.
  await worker2.service.send("alice", bot.id, { requestId: randomUUID(), generation: 2, text: "Gen 2" });
  await worker2.worker.tick();
  for (let i = 0; i < 200; i++) {
    if (stopped) throw new Error("Stopped");
    if (!(await worker2.service.snapshot("alice", bot.id)).busy) break;
    await Bun.sleep(5);
  }
  await worker2.service.clear("alice", bot.id, { requestId: randomUUID(), generation: 2 });
  await reuseLegacyCleanupKey(worker2.store);
  pauseWorker3Forget = true;
  failWorker3Once = true;
  void worker3.worker.tick();
  await worker3Entered;

  const row2Before = (await worker2.store.workspace.list("alice", "cleanup", { botId: bot.id, limit: 20 })).find(
    (r) => (r.data as { type?: string }).type === "engine",
  )!;
  expect(row2Before.id).toBe(row1.id);
  expect(row2Before.version).toBe(2);
  const cleanupId2 = (row2Before.data as { cleanupId?: string }).cleanupId!;
  expect(cleanupId2).toBeDefined();
  expect(cleanupId2).not.toBe(cleanupId1);

  // 4. Resume stale worker1 (holding v2 + cleanupId1): must cause ZERO mutation to worker3's v2 + cleanupId2 row!
  releaseWorker1();
  await Bun.sleep(50);
  const row2AfterStale = (await worker2.store.workspace.list("alice", "cleanup", { botId: bot.id, limit: 20 })).find(
    (r) => (r.data as { type?: string }).type === "engine",
  )!;
  expect(row2AfterStale).toBeDefined();
  expect(row2AfterStale.version).toBe(2);
  expect((row2AfterStale.data as { cleanupId?: string }).cleanupId).toBe(cleanupId2);
  expect((row2AfterStale.data as { phase?: string }).phase).toBeUndefined();

  // 5. Release worker3 -> encounters transient pre-dispatch failure -> row survives as pending retry -> succeeds on next tick!
  releaseWorker3();
  for (let i = 0; i < 100; i++) {
    if (stopped) throw new Error("Stopped");
    const row = (await worker2.store.workspace.list("alice", "cleanup", { botId: bot.id, limit: 20 })).find(
      (r) => (r.data as { type?: string }).type === "engine",
    );
    if (row && row.state === "pending" && (row.data as { attempts?: number }).attempts === 1) break;
    await Bun.sleep(5);
  }
  clockOffset += 10_000;
  await worker3.worker.tick();
  for (let i = 0; i < 100; i++) {
    if (stopped) throw new Error("Stopped");
    const rows = await worker2.store.workspace.list("alice", "cleanup", { botId: bot.id, limit: 20 });
    if (!rows.some((r) => (r.data as { type?: string }).type === "engine")) break;
    await Bun.sleep(5);
  }
  expect(forgotten).toEqual(["reused-r8-1", "reused-r8-1"]);
  expect(await readApplicationSessionBinding(worker2.metadata, "alice", "reused-r8-1")).toBeNull();
});

test("B2-R8-02: settling chat cleanup finishes cleanly even when a new Bot task reuses the same native session ID, while unstarted cleanup still protects active task sessions", async () => {
  const root = await temporaryDir("panda-b2-r8-02-");
  const harnessDb = join(root, "harness.sqlite");
  const botsDb = join(root, "bots.sqlite");
  const alice = { owner: "alice", administrator: true };

  let clockOffset = 0;
  const fakeNow = () => Date.now() + clockOffset;
  const forgotten: string[] = [];
  let failAckOnce = true;

  const stubInfo: HarnessAgentInfo = {
    catalogPhase: "initialize",
    protocol: "codex/app-server",
    capabilities: {
      text: true,
      imageInput: false,
      fileInput: false,
      tools: true,
      permissions: true,
      permissionModes: ["ask", "always-approve"],
      load: true,
      models: true,
      imageGeneration: "unknown",
    },
    models: [{ id: "gpt-custom", name: "GPT Custom", isDefault: true, efforts: [] }],
    currentModel: "gpt-custom",
    commands: [],
  };

  const rawProfiles = harnessProfiles(root, mockDriver, {
    PATH: process.env.PATH,
    PANDA_FORCE_APP_SERVER_MODE: "isolated",
    PANDA_FORCE_HARNESS_PROFILES: "[]",
    PANDA_FORCE_CODEX_HARNESS_PROFILES: JSON.stringify([
      { id: "custom-codex", name: "Custom Codex Socket", socketPath: join(root, "custom-codex.sock") },
    ]),
  });
  const profiles = rawProfiles.map((profile) =>
    profile.id === "custom-codex"
      ? {
          ...profile,
          applicationEngine: () => ({
            id: "custom-codex",
            persistentSession: true,
            async forget(id: string) {
              forgotten.push(id);
            },
            async run(
              input: { sessionId?: string; prompt: string },
              callbacks: {
                session?(id: string): void | Promise<void>;
                started(scope: { sessionId: string; runId: string }): void | Promise<void>;
                call(call: {
                  sessionId: string;
                  runId: string;
                  callId: string;
                  name: string;
                  arguments: Record<string, unknown>;
                }): Promise<unknown>;
              },
            ) {
              const assigned = input.sessionId || "shared-chat-task-1";
              const scope = { sessionId: assigned, runId: randomUUID() };
              await callbacks.session?.(assigned);
              await callbacks.started(scope);
              if (input.prompt.includes("externalTaskId")) {
                const parsed = JSON.parse(input.prompt) as { taskId: string };
                await callbacks.call({
                  ...scope,
                  callId: randomUUID(),
                  name: "panda_bot_decide",
                  arguments: { taskId: parsed.taskId, decision: "complete", reason: "Task done" },
                });
              } else {
                await callbacks.call({
                  ...scope,
                  callId: randomUUID(),
                  name: "panda_bot_chat_reply",
                  arguments: { text: "Chat reply" },
                });
              }
              return { ...scope, status: "completed" as const };
            },
          }),
          factory: {
            create: async (): Promise<HarnessAgent> => ({
              initialize: async () => stubInfo,
              create: async (cwd) => ({ id: "custom-native", cwd, info: stubInfo }),
              load: async (id, cwd) => ({ id, cwd, info: stubInfo }),
              prompt: async () => ({ stopReason: "complete" }),
              cancel: async () => {},
              respondPermission: async () => {},
              close: async () => {},
            }),
          },
        }
      : profile,
  );

  let registryInitialized = false;
  const openStack = async (injectAckFailure: boolean) => {
    const metadata = new SQLiteHarnessMetadata(harnessDb);
    const registry = new HarnessRegistry(metadata, profiles);
    if (!registryInitialized) {
      await registry.initialize();
      registryInitialized = true;
    }
    const port = applicationRuntimes({
      registry,
      scratchRoot: join(root, "scratch"),
      principal: async () => alice,
      now: fakeNow,
      codex: () => ({
        id: "codex",
        persistentSession: true,
        forget: async () => {},
        run: async (_input, callbacks) => {
          const scope = { sessionId: "unused", runId: randomUUID() };
          await callbacks.started(scope);
          return { ...scope, status: "completed" };
        },
      }),
    });
    const store = new BotStore(botsDb);
    const service = new BotChatService(store);
    const worker = new BotChatWorker(
      store,
      (b) => {
        const base = port.engine(b.owner, b, root, "bot-chat");
        if (!injectAckFailure) return base;
        return {
          ...base,
          async acknowledgeForget(sessionId, cleanupId) {
            if (failAckOnce) {
              failAckOnce = false;
              throw new Error("Simulated acknowledgeForget failure");
            }
            return base.acknowledgeForget?.(sessionId, cleanupId);
          },
        };
      },
      () => root,
      undefined,
      fakeNow,
    );
    return { metadata, port, store, service, worker };
  };

  let stopped = false;
  const first = await openStack(true);
  let closedFirst = false;
  cleanups.push(async () => {
    stopped = true;
    if (!closedFirst) {
      await first.worker.close();
      first.store.close();
      first.metadata.close();
    }
  });

  // 1. Old human chat deleted on provider -> fails during acknowledgeForget so queue persists phase="settling".
  const bot = first.store.createBot("alice", {
    name: "R8-02 Bot",
    code: "r8-02-bot",
    runtimeId: "custom-codex",
    model: "gpt-custom",
  });
  await first.service.send("alice", bot.id, { requestId: randomUUID(), generation: 1, text: "Old chat" });
  await first.worker.tick();
  for (let i = 0; i < 200; i++) {
    if (stopped) throw new Error("Stopped");
    if (!(await first.service.snapshot("alice", bot.id)).busy) break;
    await Bun.sleep(5);
  }
  await first.service.clear("alice", bot.id, { requestId: randomUUID(), generation: 1 });
  const queued = (await first.store.workspace.list("alice", "cleanup", { botId: bot.id, limit: 20 })).find(
    (r) => (r.data as { type?: string }).type === "engine",
  )!;
  await first.worker.tick();
  let cleanupId: string | undefined;
  for (let i = 0; i < 100; i++) {
    if (stopped) throw new Error("Stopped");
    const row = (await first.store.workspace.list("alice", "cleanup", { botId: bot.id, limit: 20 })).find(
      (r) => r.id === queued.id,
    );
    if (row && row.state === "pending" && (row.data as { phase?: string }).phase === "settling") {
      cleanupId = (row.data as { cleanupId?: string }).cleanupId;
      break;
    }
    await Bun.sleep(5);
  }
  expect(cleanupId).toBeDefined();
  expect(forgotten).toEqual(["shared-chat-task-1"]);

  // Close & reopen both SQLite DBs.
  await first.worker.close();
  first.store.close();
  first.metadata.close();
  closedFirst = true;

  const second = await openStack(false);
  cleanups.push(async () => {
    await second.worker.close();
    second.store.close();
    second.metadata.close();
  });

  // 2. A new Bot background task runs and reuses the EXACT same native session ID ("shared-chat-task-1") with purpose="bots"!
  const taskWorker = new BotWorker(
    second.store,
    (b) => second.port.engine(b.owner, b, root, "bots"),
    join(root, "task-scratch"),
  );
  cleanups.push(() => taskWorker.close());
  const task = second.store.submit(
    second.store.bot("alice", bot.id),
    { externalTaskId: "r8-task-1", instructions: "Decide", input: { text: "Reuse ID for task", images: [] } },
    "r8-task-1",
  ).task;
  await taskWorker.tick();
  for (let i = 0; i < 200; i++) {
    if (stopped) throw new Error("Stopped");
    if (second.store.task("alice", task.id).status === "completed") break;
    await Bun.sleep(5);
  }
  expect(second.store.bot("alice", bot.id).sessionId).toBe("shared-chat-task-1");
  expect(await readApplicationSessionBinding(second.metadata, "alice", "shared-chat-task-1")).toMatchObject({
    purpose: "bots",
    runtimeId: "custom-codex",
  });

  // 3. Old chat cleanup (phase="settling") must settle cleanly WITHOUT being blocked by bot.sessionId === "shared-chat-task-1"
  // and WITHOUT calling provider forget() or disturbing the new bots binding!
  clockOffset += 10_000;
  await second.worker.tick();
  for (let i = 0; i < 100; i++) {
    if (stopped) throw new Error("Stopped");
    const rows = await second.store.workspace.list("alice", "cleanup", { botId: bot.id, limit: 20 });
    if (!rows.some((r) => r.id === queued.id)) break;
    await Bun.sleep(5);
  }
  expect(
    (await second.store.workspace.list("alice", "cleanup", { botId: bot.id, limit: 20 })).some(
      (r) => r.id === queued.id,
    ),
  ).toBe(false);
  expect(forgotten).toEqual(["shared-chat-task-1"]);
  expect(await readApplicationSessionDeleteReceipt(second.metadata, "alice", cleanupId!)).toMatchObject({
    status: "settled",
  });
  // Active task session binding remains completely intact.
  expect(await readApplicationSessionBinding(second.metadata, "alice", "shared-chat-task-1")).toMatchObject({
    purpose: "bots",
    runtimeId: "custom-codex",
  });

  // 4. Control: an unstarted (non-settling) chat cleanup matching active bot.sessionId is STILL blocked from deleting the task session!
  const unstartedKey = { kind: "cleanup" as const, id: bot.id + ":engine:shared-chat-task-1" };
  await second.store.workspace.batch("alice", {
    checks: [{ ...unstartedKey, version: null }],
    puts: [
      {
        ...unstartedKey,
        botId: bot.id,
        state: "pending",
        dueAt: 0,
        expiresAt: null,
        data: { type: "engine", sessionId: "shared-chat-task-1", model: "gpt-custom", runtimeId: "custom-codex" },
      },
    ],
  });
  await second.worker.tick();
  for (let i = 0; i < 100; i++) {
    if (stopped) throw new Error("Stopped");
    const row = await second.store.workspace.get("alice", unstartedKey);
    if (row && row.state === "pending" && (row.data as { attempts?: number }).attempts === 1) break;
    await Bun.sleep(5);
  }
  expect(forgotten).toEqual(["shared-chat-task-1"]);
  expect(await readApplicationSessionBinding(second.metadata, "alice", "shared-chat-task-1")).toMatchObject({
    purpose: "bots",
    runtimeId: "custom-codex",
  });
});

test("B2-R9-01a: stale auto-claim snapshots at v1/v1 (new or legacy runtime mismatch) and v3/v3 never overwrite or drop a recreated cleanup row", async () => {
  const root = await temporaryDir("panda-b2-r9-01a-");
  const botsDb = join(root, "r9-01a-bots.sqlite");
  const store1 = new BotStore(botsDb);
  const store2 = new BotStore(botsDb);
  cleanups.push(() => {
    store2.close();
    store1.close();
  });

  const bot = store1.createBot("alice", {
    name: "R9-01a Bot",
    code: "r9-01a-bot",
    runtimeId: "custom-codex",
    model: "gpt-custom",
  });
  const key = { kind: "cleanup" as const, id: bot.id + ":engine:reused-r9" };

  // 1. v1/v1 collision between two enqueued rows with distinct cleanupIds (C1 vs C2):
  // worker1 scans row1 (v1, C1) and pauses before claim batch; row1 is removed and row2 (v1, C2, different runtimeId) is enqueued.
  await store1.workspace.batch("alice", {
    checks: [{ ...key, version: null }],
    puts: [
      {
        ...key,
        botId: bot.id,
        state: "pending",
        dueAt: 0,
        expiresAt: null,
        data: {
          type: "engine",
          sessionId: "reused-r9",
          model: "gpt-custom",
          runtimeId: "custom-codex",
          cleanupId: "c-v1-old",
        },
      },
    ],
  });

  let pauseClaim = true;
  let pausedResolve!: () => void;
  const paused = new Promise<void>((resolve) => {
    pausedResolve = resolve;
  });
  let releaseClaim!: () => void;
  const gate = new Promise<void>((resolve) => {
    releaseClaim = resolve;
  });
  cleanups.push(() => releaseClaim?.());

  const originalBatch = store1.workspace.batch.bind(store1.workspace);
  store1.workspace.batch = async (owner, mutation) => {
    if (pauseClaim && mutation.puts?.some((p) => p.kind === "cleanup" && p.state === "running")) {
      pauseClaim = false;
      pausedResolve();
      await gate;
    }
    return originalBatch(owner, mutation);
  };

  const w1Forgotten: string[] = [];
  const worker1 = new BotChatWorker(
    store1,
    () => ({
      id: "custom-codex",
      persistentSession: true,
      async forget(id) {
        w1Forgotten.push(id);
      },
      run: async () => ({ sessionId: "unused", runId: "unused", status: "completed" }),
    }),
    () => root,
  );
  cleanups.push(() => worker1.close());

  const w1Tick = worker1.tick();
  await paused;

  // Replace row1 (v1, c-v1-old, custom-codex) with row2 (v1, c-v1-new, codex) via independent connection store2.
  expect(await store2.workspace.batch("alice", { checks: [{ ...key, version: 1 }], removes: [key] })).toBe(true);
  expect(
    await store2.workspace.batch("alice", {
      checks: [{ ...key, version: null }],
      puts: [
        {
          ...key,
          botId: bot.id,
          state: "pending",
          dueAt: 0,
          expiresAt: null,
          data: {
            type: "engine",
            sessionId: "reused-r9",
            model: "gpt-legacy",
            runtimeId: "codex",
            cleanupId: "c-v1-new",
          },
        },
      ],
    }),
  ).toBe(true);

  // Resume stale worker1 -> its claim check carries cleanupId="c-v1-old" -> returns false -> ZERO mutation to row2!
  releaseClaim();
  await w1Tick;
  expect(w1Forgotten).toEqual([]);
  const row2AfterV1 = await store2.workspace.get<{ runtimeId?: string; cleanupId?: string }>("alice", key);
  expect(row2AfterV1).toBeDefined();
  expect(row2AfterV1!.version).toBe(1);
  expect(row2AfterV1!.state).toBe("pending");
  expect(row2AfterV1!.data.runtimeId).toBe("codex");
  expect(row2AfterV1!.data.cleanupId).toBe("c-v1-new");

  // 2. Legacy v1/v1 row without cleanupId: stale check with cleanupId=null and runtimeId="custom-codex"
  // must NOT overwrite a new row (having cleanupId) OR another legacy row with runtimeId="codex".
  expect(
    await store2.workspace.batch("alice", {
      checks: [{ ...key, version: 1, cleanupId: null, runtimeId: "custom-codex", state: "pending" }],
      puts: [
        {
          ...key,
          botId: bot.id,
          state: "running",
          dueAt: Date.now() + 30000,
          expiresAt: null,
          data: { type: "engine", sessionId: "reused-r9", model: "gpt-custom", runtimeId: "custom-codex" },
        },
      ],
    }),
  ).toBe(false);
  // Replace with legacy row lacking cleanupId on runtimeId="codex"; stale custom-codex legacy check must STILL fail!
  expect(await store2.workspace.batch("alice", { checks: [{ ...key, version: 1 }], removes: [key] })).toBe(true);
  expect(
    await store2.workspace.batch("alice", {
      checks: [{ ...key, version: null }],
      puts: [
        {
          ...key,
          botId: bot.id,
          state: "pending",
          dueAt: 0,
          expiresAt: null,
          data: { type: "engine", sessionId: "reused-r9", model: "gpt-legacy", runtimeId: "codex" },
        },
      ],
    }),
  ).toBe(true);
  expect(
    await store2.workspace.batch("alice", {
      checks: [{ ...key, version: 1, cleanupId: null, runtimeId: "custom-codex", state: "pending" }],
      puts: [
        {
          ...key,
          botId: bot.id,
          state: "running",
          dueAt: Date.now() + 30000,
          expiresAt: null,
          data: { type: "engine", sessionId: "reused-r9", model: "gpt-custom", runtimeId: "custom-codex" },
        },
      ],
    }),
  ).toBe(false);

  // 3. v3/v3 collision: stale check carrying (version=3, cleanupId="c-v3-old") must NOT claim/remove new row at (version=3, cleanupId="c-v3-new").
  expect(await store2.workspace.batch("alice", { checks: [{ ...key, version: 1 }], removes: [key] })).toBe(true);
  await store2.workspace.batch("alice", {
    checks: [{ ...key, version: null }],
    puts: [
      {
        ...key,
        botId: bot.id,
        state: "pending",
        dueAt: 0,
        expiresAt: null,
        data: {
          type: "engine",
          sessionId: "reused-r9",
          model: "gpt-custom",
          runtimeId: "custom-codex",
          cleanupId: "c-v3-new",
        },
      },
    ],
  });
  for (let v = 1; v < 3; v++) {
    await store2.workspace.batch("alice", {
      checks: [{ ...key, version: v, cleanupId: "c-v3-new" }],
      puts: [
        {
          ...key,
          botId: bot.id,
          state: "pending",
          dueAt: 0,
          expiresAt: null,
          data: {
            type: "engine",
            sessionId: "reused-r9",
            model: "gpt-custom",
            runtimeId: "custom-codex",
            cleanupId: "c-v3-new",
            attempts: v,
          },
        },
      ],
    });
  }
  expect(
    await store2.workspace.batch("alice", {
      checks: [{ ...key, version: 3, cleanupId: "c-v3-old", state: "pending", dueBefore: Date.now() }],
      puts: [
        {
          ...key,
          botId: bot.id,
          state: "running",
          dueAt: Date.now() + 30000,
          expiresAt: null,
          data: {
            type: "engine",
            sessionId: "reused-r9",
            model: "gpt-custom",
            runtimeId: "custom-codex",
            cleanupId: "c-v3-old",
          },
        },
      ],
    }),
  ).toBe(false);
  const stillV3 = await store2.workspace.get<{ cleanupId?: string }>("alice", key);
  expect(stillV3?.version).toBe(3);
  expect(stillV3?.data.cleanupId).toBe("c-v3-new");
});

test("B2-R9-01b: stale manual retryCleanup snapshot at v3/v3 cannot modify or reset a recreated cleanup row with a different cleanupId", async () => {
  const root = await temporaryDir("panda-b2-r9-01b-");
  const botsDb = join(root, "r9-01b-bots.sqlite");
  const store1 = new BotStore(botsDb);
  const store2 = new BotStore(botsDb);
  cleanups.push(() => {
    store2.close();
    store1.close();
  });

  const bot = store1.createBot("alice", {
    name: "R9-01b Bot",
    code: "r9-01b-bot",
    runtimeId: "custom-codex",
    model: "gpt-custom",
  });
  const key = { kind: "cleanup" as const, id: bot.id + ":engine:reused-retry" };

  // Seed blocked row1 at version 3 with cleanupId="retry-old".
  const putVersion = async (
    store: BotStore,
    version: number | null,
    state: string,
    cleanupId: string,
    dueAt: number | null,
  ) =>
    store.workspace.batch("alice", {
      checks: [{ ...key, version }],
      puts: [
        {
          ...key,
          botId: bot.id,
          state,
          dueAt,
          expiresAt: null,
          data: {
            type: "engine",
            sessionId: "reused-retry",
            model: "gpt-custom",
            runtimeId: "custom-codex",
            cleanupId,
          },
        },
      ],
    });
  await putVersion(store2, null, "pending", "retry-old", 0);
  await putVersion(store2, 1, "pending", "retry-old", 0);
  await putVersion(store2, 2, "blocked", "retry-old", null);

  let pauseRetry = true;
  let pausedResolve!: () => void;
  const paused = new Promise<void>((resolve) => {
    pausedResolve = resolve;
  });
  let releaseRetry!: () => void;
  const gate = new Promise<void>((resolve) => {
    releaseRetry = resolve;
  });
  cleanups.push(() => releaseRetry?.());

  const originalBatch = store1.workspace.batch.bind(store1.workspace);
  store1.workspace.batch = async (owner, mutation) => {
    if (pauseRetry && mutation.puts?.some((p) => p.kind === "cleanup" && p.state === "pending")) {
      pauseRetry = false;
      pausedResolve();
      await gate;
    }
    return originalBatch(owner, mutation);
  };

  const w1Forgotten: string[] = [];
  const worker1 = new BotChatWorker(
    store1,
    () => ({
      id: "custom-codex",
      persistentSession: true,
      async forget(id) {
        w1Forgotten.push(id);
      },
      run: async () => ({ sessionId: "unused", runId: "unused", status: "completed" }),
    }),
    () => root,
  );
  cleanups.push(() => worker1.close());

  const retryPromise = worker1.retryCleanup("alice", bot.id);
  await paused;

  // Replace row1 (v3, retry-old, blocked) with row2 (v3, retry-new, blocked) via independent connection store2.
  expect(await store2.workspace.batch("alice", { checks: [{ ...key, version: 3 }], removes: [key] })).toBe(true);
  await putVersion(store2, null, "pending", "retry-new", Date.now() + 60_000);
  await putVersion(store2, 1, "pending", "retry-new", Date.now() + 60_000);
  await putVersion(store2, 2, "blocked", "retry-new", null);

  // Resume stale retryCleanup -> check carries cleanupId="retry-old" -> returns false -> row2 stays untouched!
  releaseRetry();
  await retryPromise;
  expect(w1Forgotten).toEqual([]);
  const row2 = await store2.workspace.get<{ cleanupId?: string }>("alice", key);
  expect(row2).toBeDefined();
  expect(row2!.version).toBe(3);
  expect(row2!.state).toBe("blocked");
  expect(row2!.data.cleanupId).toBe("retry-new");
});

test("B2-R9-02: confirmed receipt before phase=settling settles despite reused Bot task session ID, while missing/pending/conflicting receipts keep task session protected", async () => {
  const root = await temporaryDir("panda-b2-r9-02-");
  const harnessDb = join(root, "r9-02-harness.sqlite");
  const botsDb = join(root, "r9-02-bots.sqlite");
  const alice = { owner: "alice", administrator: true };

  let clockOffset = 0;
  const fakeNow = () => Date.now() + clockOffset;
  const forgotten: string[] = [];
  let failMarkSettlingOnce = true;

  const stubInfo: HarnessAgentInfo = {
    catalogPhase: "initialize",
    protocol: "codex/app-server",
    capabilities: {
      text: true,
      imageInput: false,
      fileInput: false,
      tools: true,
      permissions: true,
      permissionModes: ["ask", "always-approve"],
      load: true,
      models: true,
      imageGeneration: "unknown",
    },
    models: [{ id: "gpt-custom", name: "GPT Custom", isDefault: true, efforts: [] }],
    currentModel: "gpt-custom",
    commands: [],
  };

  const rawProfiles = harnessProfiles(root, mockDriver, {
    PATH: process.env.PATH,
    PANDA_FORCE_APP_SERVER_MODE: "isolated",
    PANDA_FORCE_HARNESS_PROFILES: "[]",
    PANDA_FORCE_CODEX_HARNESS_PROFILES: JSON.stringify([
      { id: "custom-codex", name: "Custom Codex Socket", socketPath: join(root, "custom-codex.sock") },
    ]),
  });
  const profiles = rawProfiles.map((profile) =>
    profile.id === "custom-codex"
      ? {
          ...profile,
          applicationEngine: () => ({
            id: "custom-codex",
            persistentSession: true,
            async forget(id: string) {
              forgotten.push(id);
            },
            async run(
              input: { sessionId?: string; prompt: string },
              callbacks: {
                session?(id: string): void | Promise<void>;
                started(scope: { sessionId: string; runId: string }): void | Promise<void>;
                call(call: {
                  sessionId: string;
                  runId: string;
                  callId: string;
                  name: string;
                  arguments: Record<string, unknown>;
                }): Promise<unknown>;
              },
            ) {
              const assigned = input.sessionId || "shared-r9-task-chat";
              const scope = { sessionId: assigned, runId: randomUUID() };
              await callbacks.session?.(assigned);
              await callbacks.started(scope);
              if (input.prompt.includes("externalTaskId")) {
                const parsed = JSON.parse(input.prompt) as { taskId: string };
                await callbacks.call({
                  ...scope,
                  callId: randomUUID(),
                  name: "panda_bot_decide",
                  arguments: { taskId: parsed.taskId, decision: "complete", reason: "Task done" },
                });
              } else {
                await callbacks.call({
                  ...scope,
                  callId: randomUUID(),
                  name: "panda_bot_chat_reply",
                  arguments: { text: "Chat reply" },
                });
              }
              return { ...scope, status: "completed" as const };
            },
          }),
          factory: {
            create: async (): Promise<HarnessAgent> => ({
              initialize: async () => stubInfo,
              create: async (cwd) => ({ id: "custom-native", cwd, info: stubInfo }),
              load: async (id, cwd) => ({ id, cwd, info: stubInfo }),
              prompt: async () => ({ stopReason: "complete" }),
              cancel: async () => {},
              respondPermission: async () => {},
              close: async () => {},
            }),
          },
        }
      : profile,
  );

  let registryInitialized = false;
  const openStack = async (injectSettlingWriteFailure: boolean) => {
    const metadata = new SQLiteHarnessMetadata(harnessDb);
    const registry = new HarnessRegistry(metadata, profiles);
    if (!registryInitialized) {
      await registry.initialize();
      registryInitialized = true;
    }
    const port = applicationRuntimes({
      registry,
      scratchRoot: join(root, "scratch"),
      principal: async () => alice,
      now: fakeNow,
      codex: () => ({
        id: "codex",
        persistentSession: true,
        forget: async () => {},
        run: async (_input, callbacks) => {
          const scope = { sessionId: "unused", runId: randomUUID() };
          await callbacks.started(scope);
          return { ...scope, status: "completed" };
        },
      }),
    });
    const store = new BotStore(botsDb);
    if (injectSettlingWriteFailure) {
      const originalBatch = store.workspace.batch.bind(store.workspace);
      store.workspace.batch = async (owner, mutation) => {
        if (
          failMarkSettlingOnce &&
          mutation.puts?.some((p) => p.kind === "cleanup" && (p.data as { phase?: string }).phase === "settling")
        ) {
          failMarkSettlingOnce = false;
          throw new Error("Simulated failure before writing phase=settling");
        }
        return originalBatch(owner, mutation);
      };
    }
    const service = new BotChatService(store);
    const worker = new BotChatWorker(
      store,
      (b) => port.engine(b.owner, b, root, "bot-chat"),
      () => root,
      undefined,
      fakeNow,
    );
    return { metadata, port, store, service, worker };
  };

  let stopped = false;
  const first = await openStack(true);
  let closedFirst = false;
  cleanups.push(async () => {
    stopped = true;
    if (!closedFirst) {
      await first.worker.close();
      first.store.close();
      first.metadata.close();
    }
  });

  // 1. Old chat deleted on provider -> Harness records confirmed receipt -> FIRST write of phase="settling" fails!
  const bot = first.store.createBot("alice", {
    name: "R9-02 Bot",
    code: "r9-02-bot",
    runtimeId: "custom-codex",
    model: "gpt-custom",
  });
  await first.service.send("alice", bot.id, { requestId: randomUUID(), generation: 1, text: "Old chat" });
  await first.worker.tick();
  for (let i = 0; i < 200; i++) {
    if (stopped) throw new Error("Stopped");
    if (!(await first.service.snapshot("alice", bot.id)).busy) break;
    await Bun.sleep(2);
  }
  await first.service.clear("alice", bot.id, { requestId: randomUUID(), generation: 1 });
  const queued = (await first.store.workspace.list("alice", "cleanup", { botId: bot.id, limit: 20 })).find(
    (r) => (r.data as { type?: string }).type === "engine",
  )!;
  const cleanupId = (queued.data as { cleanupId?: string }).cleanupId!;
  expect(cleanupId).toBeDefined();

  await first.worker.tick();
  for (let i = 0; i < 100; i++) {
    if (stopped) throw new Error("Stopped");
    const row = (await first.store.workspace.list("alice", "cleanup", { botId: bot.id, limit: 20 })).find(
      (r) => r.id === queued.id,
    );
    if (row && row.state === "pending" && (row.data as { attempts?: number }).attempts === 1) {
      expect((row.data as { phase?: string }).phase).toBeUndefined();
      break;
    }
    await Bun.sleep(2);
  }
  expect(forgotten).toEqual(["shared-r9-task-chat"]);
  expect(await readApplicationSessionDeleteReceipt(first.metadata, "alice", cleanupId)).toMatchObject({
    status: "confirmed",
  });

  // Close & reopen both SQLite DBs.
  await first.worker.close();
  first.store.close();
  first.metadata.close();
  closedFirst = true;

  const second = await openStack(false);
  cleanups.push(async () => {
    await second.worker.close();
    second.store.close();
    second.metadata.close();
  });

  // 2. New Bot background task reuses the EXACT same native session ID ("shared-r9-task-chat", purpose="bots")!
  const taskWorker = new BotWorker(
    second.store,
    (b) => second.port.engine(b.owner, b, root, "bots"),
    join(root, "task-scratch"),
  );
  cleanups.push(() => taskWorker.close());
  const task = second.store.submit(
    second.store.bot("alice", bot.id),
    { externalTaskId: "r9-task-1", instructions: "Decide", input: { text: "Reuse ID", images: [] } },
    "r9-task-1",
  ).task;
  await taskWorker.tick();
  for (let i = 0; i < 200; i++) {
    if (stopped) throw new Error("Stopped");
    if (second.store.task("alice", task.id).status === "completed") break;
    await Bun.sleep(2);
  }
  expect(second.store.bot("alice", bot.id).sessionId).toBe("shared-r9-task-chat");

  // 3. Old chat cleanup (phase=undefined, receipt=confirmed) verifies confirmed receipt BEFORE task guard ->
  // settles cleanly without blocking, without extra provider delete, and without touching new bots binding!
  clockOffset += 10_000;
  await second.worker.tick();
  for (let i = 0; i < 100; i++) {
    if (stopped) throw new Error("Stopped");
    const rows = await second.store.workspace.list("alice", "cleanup", { botId: bot.id, limit: 20 });
    if (!rows.some((r) => r.id === queued.id)) break;
    await Bun.sleep(2);
  }
  expect(
    (await second.store.workspace.list("alice", "cleanup", { botId: bot.id, limit: 20 })).some(
      (r) => r.id === queued.id,
    ),
  ).toBe(false);
  expect(forgotten).toEqual(["shared-r9-task-chat"]);
  expect(await readApplicationSessionDeleteReceipt(second.metadata, "alice", cleanupId)).toMatchObject({
    status: "settled",
  });
  expect(await readApplicationSessionBinding(second.metadata, "alice", "shared-r9-task-chat")).toMatchObject({
    purpose: "bots",
    runtimeId: "custom-codex",
  });

  // 4. Reverse controls: missing receipt, pending receipt, and another session's confirmed receipt MUST all fail task guard!
  await second.metadata.transaction(async (tx) => {
    await tx.put(
      {
        id: appSessionDeleteReceiptKey("alice", "pending-op"),
        kind: "app-session-delete",
        owner: "alice",
        revision: 1,
        data: JSON.stringify({
          cleanupId: "pending-op",
          owner: "alice",
          sessionId: "shared-r9-task-chat",
          runtimeId: "custom-codex",
          profileId: "custom-codex",
          purpose: "bot-chat",
          bindingId: "pending-bind",
          status: "pending",
          updatedAt: fakeNow(),
        }),
        updatedAt: fakeNow(),
      },
      null,
    );
    await tx.put(
      {
        id: appSessionDeleteReceiptKey("alice", "other-session-op"),
        kind: "app-session-delete",
        owner: "alice",
        revision: 1,
        data: JSON.stringify({
          cleanupId: "other-session-op",
          owner: "alice",
          sessionId: "unrelated-session",
          runtimeId: "custom-codex",
          profileId: "custom-codex",
          purpose: "bot-chat",
          bindingId: "other-bind",
          status: "confirmed",
          updatedAt: fakeNow(),
        }),
        updatedAt: fakeNow(),
      },
      null,
    );
  });

  for (const [label, opCleanupId] of [
    ["missing", "no-such-receipt"],
    ["pending", "pending-op"],
    ["conflict", "other-session-op"],
  ] as const) {
    const controlKey = { kind: "cleanup" as const, id: bot.id + ":engine:shared-r9-task-chat" };
    await second.store.workspace.batch("alice", {
      checks: [{ ...controlKey, version: null }],
      puts: [
        {
          ...controlKey,
          botId: bot.id,
          state: "pending",
          dueAt: 0,
          expiresAt: null,
          data: {
            type: "engine",
            sessionId: "shared-r9-task-chat",
            model: "gpt-custom",
            runtimeId: "custom-codex",
            cleanupId: opCleanupId,
          },
        },
      ],
    });
    await second.worker.tick();
    let sawFailure = false;
    for (let i = 0; i < 100; i++) {
      if (stopped) throw new Error(`Stopped during ${label}`);
      const row = await second.store.workspace.get<{ attempts?: number }>("alice", controlKey);
      if (row && row.state === "pending" && row.data.attempts === 1) {
        sawFailure = true;
        await second.store.workspace.batch("alice", {
          checks: [{ ...controlKey, version: row.version }],
          removes: [controlKey],
        });
        break;
      }
      await Bun.sleep(2);
    }
    expect(sawFailure).toBe(true);
  }
  expect(forgotten).toEqual(["shared-r9-task-chat"]);
  expect(await readApplicationSessionBinding(second.metadata, "alice", "shared-r9-task-chat")).toMatchObject({
    purpose: "bots",
    runtimeId: "custom-codex",
  });
});

test("B2-R10-01a: stale Gen 1 started callback after Gen 1 clear and Gen 2 session ID reuse never deletes active Gen 2 and lets Gen 2 continue chatting", async () => {
  const root = await temporaryDir("panda-b2-r10-01a-");
  const harnessDb = join(root, "harness.sqlite");
  const botsDb = join(root, "bots.sqlite");
  const alice = { owner: "alice", administrator: true };

  const forgotten: string[] = [];
  const runInputs: Array<{ sessionId?: string; prompt: string }> = [];
  let runCount = 0;
  let gen1SessionBoundResolve!: () => void;
  const gen1SessionBound = new Promise<void>((resolve) => {
    gen1SessionBoundResolve = resolve;
  });
  let releaseGen1Started!: () => void;
  const gen1StartedGate = new Promise<void>((resolve) => {
    releaseGen1Started = resolve;
  });
  let gen1CallbackSettledResolve!: () => void;
  const gen1CallbackSettled = new Promise<void>((resolve) => {
    gen1CallbackSettledResolve = resolve;
  });

  const stubInfo: HarnessAgentInfo = {
    catalogPhase: "initialize",
    protocol: "codex/app-server",
    capabilities: {
      text: true,
      imageInput: false,
      fileInput: false,
      tools: true,
      permissions: true,
      permissionModes: ["ask", "always-approve"],
      load: true,
      models: true,
      imageGeneration: "unknown",
    },
    models: [{ id: "gpt-custom", name: "GPT Custom", isDefault: true, efforts: [] }],
    currentModel: "gpt-custom",
    commands: [],
  };

  const rawProfiles = harnessProfiles(root, mockDriver, {
    PATH: process.env.PATH,
    PANDA_FORCE_APP_SERVER_MODE: "isolated",
    PANDA_FORCE_HARNESS_PROFILES: "[]",
    PANDA_FORCE_CODEX_HARNESS_PROFILES: JSON.stringify([
      { id: "custom-codex", name: "Custom Codex Socket", socketPath: join(root, "custom-codex.sock") },
    ]),
  });
  const profiles = rawProfiles.map((profile) =>
    profile.id === "custom-codex"
      ? {
          ...profile,
          applicationEngine: () => ({
            id: "custom-codex",
            persistentSession: true,
            forget: async (id: string) => {
              forgotten.push(id);
            },
            run: async (
              input: { sessionId?: string; prompt: string },
              callbacks: {
                session?: (sessionId: string) => Promise<void> | void;
                started: (scope: { sessionId: string; runId: string }) => Promise<void> | void;
                event: (event: ApplicationVisibleEvent) => Promise<void> | void;
              },
            ) => {
              runCount += 1;
              const currentRun = runCount;
              runInputs.push({ sessionId: input.sessionId, prompt: input.prompt });
              const sessionId = "reused-r10-stale-cb";
              const runId = randomUUID();
              await callbacks.session?.(sessionId);
              if (currentRun === 1) {
                gen1SessionBoundResolve();
                // Simulate a late in-flight started callback arriving after Gen 1 was cleared & Gen 2 replied.
                await gen1StartedGate;
                try {
                  await callbacks.started({ sessionId, runId });
                } finally {
                  gen1CallbackSettledResolve();
                }
                return { sessionId, runId, status: "interrupted" as const };
              }
              await callbacks.started({ sessionId, runId });
              await callbacks.event({
                kind: "message",
                text: currentRun === 2 ? "Gen 2 reply 1" : "Gen 2 reply 2",
                complete: true,
              });
              return { sessionId, runId, status: "completed" as const };
            },
          }),
          factory: {
            create: async (): Promise<HarnessAgent> => ({
              initialize: async () => stubInfo,
              create: async (cwd) => ({ id: "custom-native", cwd, info: stubInfo }),
              load: async (id, cwd) => ({ id, cwd, info: stubInfo }),
              prompt: async () => ({ stopReason: "complete" }),
              cancel: async () => {},
              respondPermission: async () => {},
              close: async () => {},
            }),
          },
        }
      : profile,
  );

  const metadata = new SQLiteHarnessMetadata(harnessDb);
  cleanups.push(() => metadata.close());
  const registry = new HarnessRegistry(metadata, profiles);
  await registry.initialize();
  const port = applicationRuntimes({
    registry,
    scratchRoot: join(root, "scratch"),
    principal: async () => alice,
    codex: () => ({
      id: "codex",
      persistentSession: true,
      forget: async () => {},
      run: async (_input, callbacks) => {
        const scope = { sessionId: "unused", runId: randomUUID() };
        await callbacks.started(scope);
        return { ...scope, status: "completed" };
      },
    }),
  });
  const store1 = new BotStore(botsDb);
  const service1 = new BotChatService(store1);
  const worker1 = new BotChatWorker(
    store1,
    (b) => port.engine(b.owner, b, root, "bot-chat"),
    () => root,
  );
  const store2 = new BotStore(botsDb);
  const service2 = new BotChatService(store2);
  const worker2 = new BotChatWorker(
    store2,
    (b) => port.engine(b.owner, b, root, "bot-chat"),
    () => root,
  );
  let stopped = false;
  cleanups.push(async () => {
    stopped = true;
    releaseGen1Started();
    await worker1.close();
    await worker2.close();
    store1.close();
    store2.close();
  });

  const bot = store1.createBot("alice", {
    name: "R10-01a Bot",
    code: "r10-01a-bot",
    runtimeId: "custom-codex",
    model: "gpt-custom",
  });

  // 1. Worker 1 starts Gen 1, binds session B1, and stalls before emitting started callback.
  await service1.send("alice", bot.id, { requestId: randomUUID(), generation: 1, text: "Gen 1 hello" });
  void worker1.tick();
  await gen1SessionBound;
  const binding1 = await readApplicationSessionBinding(metadata, "alice", "reused-r10-stale-cb");
  expect(binding1?.bindingId).toBeDefined();

  // 2. User clears Gen 1; Worker 2 deletes Gen 1 remotely and settles its cleanup row.
  await service2.clear("alice", bot.id, { requestId: randomUUID(), generation: 1 });
  await worker2.tick();
  for (let i = 0; i < 200; i++) {
    if (stopped) throw new Error("Stopped");
    const rows = await store2.workspace.list("alice", "cleanup", { botId: bot.id, limit: 20 });
    if (rows.length === 0) break;
    await Bun.sleep(5);
  }
  expect(forgotten).toEqual(["reused-r10-stale-cb"]);
  expect(await readApplicationSessionBinding(metadata, "alice", "reused-r10-stale-cb")).toBeNull();

  // 3. Gen 2 sends a message on Worker 2 and reuses the EXACT same native session ID with a brand new bindingId B2.
  await service2.send("alice", bot.id, { requestId: randomUUID(), generation: 2, text: "Gen 2 msg 1" });
  await worker2.tick();
  for (let i = 0; i < 200; i++) {
    if (stopped) throw new Error("Stopped");
    if (!(await service2.snapshot("alice", bot.id)).busy) break;
    await Bun.sleep(5);
  }
  const binding2 = await readApplicationSessionBinding(metadata, "alice", "reused-r10-stale-cb");
  expect(binding2?.bindingId).toBeDefined();
  expect(binding2?.bindingId).not.toBe(binding1?.bindingId);

  // 4. Resume Worker 1's stale Gen 1 started callback -> enqueues cleanup tagged with B1 (NOT Gen 2's B2).
  releaseGen1Started();
  await gen1CallbackSettled;
  await worker2.tick();
  for (let i = 0; i < 200; i++) {
    if (stopped) throw new Error("Stopped");
    const rows = await store2.workspace.list("alice", "cleanup", { botId: bot.id, limit: 20 });
    if (rows.length === 0) break;
    await Bun.sleep(5);
  }

  // Provider must NOT have received a second delete, and Gen 2's binding B2 must still be intact!
  expect(forgotten).toEqual(["reused-r10-stale-cb"]);
  const binding2After = await readApplicationSessionBinding(metadata, "alice", "reused-r10-stale-cb");
  expect(binding2After?.bindingId).toBe(binding2?.bindingId);

  // 5. Acceptance check: Gen 2 continues chatting cleanly by resuming its native session.
  await service2.send("alice", bot.id, { requestId: randomUUID(), generation: 2, text: "Gen 2 msg 2" });
  await worker2.tick();
  for (let i = 0; i < 200; i++) {
    if (stopped) throw new Error("Stopped");
    if (!(await service2.snapshot("alice", bot.id)).busy) break;
    await Bun.sleep(5);
  }
  const snap = await service2.snapshot("alice", bot.id);
  expect(runInputs[2]?.sessionId).toBe("reused-r10-stale-cb");
  expect(
    snap.messages.some((m) => m.role === "assistant" && m.text === "Gen 2 reply 2" && m.status === "complete"),
  ).toBe(true);
  expect(forgotten).toEqual(["reused-r10-stale-cb"]);
});

test("B2-R10-01b: lingering Gen 1 settling cleanup row never blocks Gen 2 cleanup enqueue when Gen 2 reuses the same native session ID and fails", async () => {
  const root = await temporaryDir("panda-b2-r10-01b-");
  const harnessDb = join(root, "harness.sqlite");
  const botsDb = join(root, "bots.sqlite");
  const alice = { owner: "alice", administrator: true };

  let clockOffset = 0;
  const fakeNow = () => Date.now() + clockOffset;
  const forgotten: string[] = [];
  let runCount = 0;
  let failGen1AckOnce = true;
  let failGen2ForgetOnce = false;

  const stubInfo: HarnessAgentInfo = {
    catalogPhase: "initialize",
    protocol: "codex/app-server",
    capabilities: {
      text: true,
      imageInput: false,
      fileInput: false,
      tools: true,
      permissions: true,
      permissionModes: ["ask", "always-approve"],
      load: true,
      models: true,
      imageGeneration: "unknown",
    },
    models: [{ id: "gpt-custom", name: "GPT Custom", isDefault: true, efforts: [] }],
    currentModel: "gpt-custom",
    commands: [],
  };

  const rawProfiles = harnessProfiles(root, mockDriver, {
    PATH: process.env.PATH,
    PANDA_FORCE_APP_SERVER_MODE: "isolated",
    PANDA_FORCE_HARNESS_PROFILES: "[]",
    PANDA_FORCE_CODEX_HARNESS_PROFILES: JSON.stringify([
      { id: "custom-codex", name: "Custom Codex Socket", socketPath: join(root, "custom-codex.sock") },
    ]),
  });
  const profiles = rawProfiles.map((profile) =>
    profile.id === "custom-codex"
      ? {
          ...profile,
          applicationEngine: () => ({
            id: "custom-codex",
            persistentSession: true,
            forget: async (id: string) => {
              forgotten.push(id);
            },
            run: async (
              _input: { sessionId?: string },
              callbacks: {
                session?: (sessionId: string) => Promise<void> | void;
                started: (scope: { sessionId: string; runId: string }) => Promise<void> | void;
                event: (event: ApplicationVisibleEvent) => Promise<void> | void;
              },
            ) => {
              runCount += 1;
              const sessionId = "reused-r10-settling";
              const runId = randomUUID();
              await callbacks.session?.(sessionId);
              await callbacks.started({ sessionId, runId });
              if (runCount === 2) {
                return { sessionId, runId, status: "failed" as const, failure: "failed" as const };
              }
              await callbacks.event({ kind: "message", text: "Gen 1 ok", complete: true });
              return { sessionId, runId, status: "completed" as const };
            },
          }),
          factory: {
            create: async (): Promise<HarnessAgent> => ({
              initialize: async () => stubInfo,
              create: async (cwd) => ({ id: "custom-native", cwd, info: stubInfo }),
              load: async (id, cwd) => ({ id, cwd, info: stubInfo }),
              prompt: async () => ({ stopReason: "complete" }),
              cancel: async () => {},
              respondPermission: async () => {},
              close: async () => {},
            }),
          },
        }
      : profile,
  );

  const openStack = async () => {
    const metadata = new SQLiteHarnessMetadata(harnessDb);
    const registry = new HarnessRegistry(metadata, profiles);
    await registry.initialize();
    const port = applicationRuntimes({
      registry,
      scratchRoot: join(root, "scratch"),
      principal: async () => alice,
      now: fakeNow,
      codex: () => ({
        id: "codex",
        persistentSession: true,
        forget: async () => {},
        run: async (_input, callbacks) => {
          const scope = { sessionId: "unused", runId: randomUUID() };
          await callbacks.started(scope);
          return { ...scope, status: "completed" };
        },
      }),
    });
    const store = new BotStore(botsDb);
    const service = new BotChatService(store);
    const worker = new BotChatWorker(
      store,
      (b) => {
        const base = port.engine(b.owner, b, root, "bot-chat");
        return {
          ...base,
          async forget(id, opts) {
            if (failGen2ForgetOnce) {
              failGen2ForgetOnce = false;
              throw new Error("Simulated transient pre-dispatch failure on Gen 2 before reopen");
            }
            return base.forget?.(id, opts);
          },
          async acknowledgeForget(id, cleanupId) {
            if (failGen1AckOnce) {
              failGen1AckOnce = false;
              throw new Error("Simulated settling pause during acknowledgeForget");
            }
            return base.acknowledgeForget?.(id, cleanupId);
          },
        };
      },
      () => root,
      undefined,
      fakeNow,
    );
    return {
      metadata,
      store,
      service,
      worker,
      close: async () => {
        await worker.close();
        store.close();
        metadata.close();
      },
    };
  };

  let stopped = false;
  cleanups.push(() => {
    stopped = true;
  });

  const first = await openStack();
  cleanups.push(() => first.close());

  // 1. Gen 1 completes, user clears -> remote delete succeeds, cleanup pauses in phase="settling".
  const bot = first.store.createBot("alice", {
    name: "R10-01b Bot",
    code: "r10-01b-bot",
    runtimeId: "custom-codex",
    model: "gpt-custom",
  });
  await first.service.send("alice", bot.id, { requestId: randomUUID(), generation: 1, text: "Gen 1" });
  await first.worker.tick();
  for (let i = 0; i < 200; i++) {
    if (stopped) throw new Error("Stopped");
    if (!(await first.service.snapshot("alice", bot.id)).busy) break;
    await Bun.sleep(5);
  }
  const binding1 = await readApplicationSessionBinding(first.metadata, "alice", "reused-r10-settling");
  expect(binding1?.bindingId).toBeDefined();

  await first.service.clear("alice", bot.id, { requestId: randomUUID(), generation: 1 });
  await first.worker.tick();
  for (let i = 0; i < 200; i++) {
    if (stopped) throw new Error("Stopped");
    const rows = await first.store.workspace.list("alice", "cleanup", { botId: bot.id, limit: 20 });
    const engineRow = rows.find((r) => (r.data as { type?: string }).type === "engine");
    if (engineRow && (engineRow.data as { phase?: string }).phase === "settling" && engineRow.state === "pending")
      break;
    await Bun.sleep(5);
  }
  expect(forgotten).toEqual(["reused-r10-settling"]);
  expect(await readApplicationSessionBinding(first.metadata, "alice", "reused-r10-settling")).toBeNull();

  // 2. While Gen 1's settling row is still lingering, Gen 2 reuses the SAME native session ID and FAILS.
  // Inject one transient pre-delete error on Gen 2's first cleanup attempt so we can observe both rows coexisting before reopen.
  failGen2ForgetOnce = true;
  await first.service.send("alice", bot.id, { requestId: randomUUID(), generation: 2, text: "Gen 2 fails" });
  await first.worker.tick();
  for (let i = 0; i < 200; i++) {
    if (stopped) throw new Error("Stopped");
    const snap = await first.service.snapshot("alice", bot.id);
    const engineRows = (await first.store.workspace.list("alice", "cleanup", { botId: bot.id, limit: 20 })).filter(
      (r) => (r.data as { type?: string }).type === "engine",
    );
    if (!snap.busy && engineRows.length === 2 && engineRows.every((r) => r.state === "pending")) break;
    await Bun.sleep(5);
  }

  // Both cleanup rows must coexist (Gen 1 in settling, Gen 2 pending/enqueued with distinct bindingId B2).
  const binding2 = await readApplicationSessionBinding(first.metadata, "alice", "reused-r10-settling");
  expect(binding2?.bindingId).toBeDefined();
  expect(binding2?.bindingId).not.toBe(binding1?.bindingId);

  const cleanupsDuring = (await first.store.workspace.list("alice", "cleanup", { botId: bot.id, limit: 20 })).filter(
    (r) => (r.data as { type?: string }).type === "engine",
  );
  expect(cleanupsDuring).toHaveLength(2);
  const bindingIds = cleanupsDuring.map((r) => (r.data as { bindingId?: string }).bindingId);
  expect(bindingIds).toContain(binding1!.bindingId);
  expect(bindingIds).toContain(binding2!.bindingId);
  await first.close();

  // 3. Reopen both SQLite databases and advance past retry backoff -> Gen 1 settles locally, Gen 2 deletes remotely!
  const second = await openStack();
  cleanups.push(() => second.close());
  clockOffset += 15_000;
  await second.worker.tick();
  for (let i = 0; i < 200; i++) {
    if (stopped) throw new Error("Stopped");
    const rows = await second.store.workspace.list("alice", "cleanup", { botId: bot.id, limit: 20 });
    if (rows.length === 0) break;
    await Bun.sleep(5);
  }
  expect(forgotten).toEqual(["reused-r10-settling", "reused-r10-settling"]);
  expect(await readApplicationSessionBinding(second.metadata, "alice", "reused-r10-settling")).toBeNull();
});

test("B2-R10-01c: bindingId controls preserve same-generation coalescing, reject forged/expired bindingIds fail-closed, and block late new-session hijack", async () => {
  const root = await temporaryDir("panda-b2-r10-01c-");
  const harnessDb = join(root, "harness.sqlite");
  const botsDb = join(root, "bots.sqlite");
  const alice = { owner: "alice", administrator: true };

  let clockOffset = 0;
  const fakeNow = () => Date.now() + clockOffset;
  const forgotten: string[] = [];

  const stubInfo: HarnessAgentInfo = {
    catalogPhase: "initialize",
    protocol: "codex/app-server",
    capabilities: {
      text: true,
      imageInput: false,
      fileInput: false,
      tools: true,
      permissions: true,
      permissionModes: ["ask", "always-approve"],
      load: true,
      models: true,
      imageGeneration: "unknown",
    },
    models: [{ id: "gpt-custom", name: "GPT Custom", isDefault: true, efforts: [] }],
    currentModel: "gpt-custom",
    commands: [],
  };

  const rawProfiles = harnessProfiles(root, mockDriver, {
    PATH: process.env.PATH,
    PANDA_FORCE_APP_SERVER_MODE: "isolated",
    PANDA_FORCE_HARNESS_PROFILES: "[]",
    PANDA_FORCE_CODEX_HARNESS_PROFILES: JSON.stringify([
      { id: "custom-codex", name: "Custom Codex Socket", socketPath: join(root, "custom-codex.sock") },
    ]),
  });
  const profiles = rawProfiles.map((profile) =>
    profile.id === "custom-codex"
      ? {
          ...profile,
          applicationEngine: () => ({
            id: "custom-codex",
            persistentSession: true,
            forget: async (id: string) => {
              forgotten.push(id);
            },
            run: async (
              _input: { sessionId?: string },
              callbacks: {
                session?: (sessionId: string) => Promise<void> | void;
                started: (scope: { sessionId: string; runId: string }) => Promise<void> | void;
              },
            ) => {
              const sessionId = "reused-r10-ctrl";
              const runId = randomUUID();
              await callbacks.session?.(sessionId);
              await callbacks.started({ sessionId, runId });
              return { sessionId, runId, status: "completed" as const };
            },
          }),
          factory: {
            create: async (): Promise<HarnessAgent> => ({
              initialize: async () => stubInfo,
              create: async (cwd) => ({ id: "custom-native", cwd, info: stubInfo }),
              load: async (id, cwd) => ({ id, cwd, info: stubInfo }),
              prompt: async () => ({ stopReason: "complete" }),
              cancel: async () => {},
              respondPermission: async () => {},
              close: async () => {},
            }),
          },
        }
      : profile,
  );

  const metadata = new SQLiteHarnessMetadata(harnessDb);
  cleanups.push(() => metadata.close());
  const registry = new HarnessRegistry(metadata, profiles);
  await registry.initialize();
  const port = applicationRuntimes({
    registry,
    scratchRoot: join(root, "scratch"),
    principal: async () => alice,
    now: fakeNow,
    codex: () => ({
      id: "codex",
      persistentSession: true,
      forget: async () => {},
      run: async (_input, callbacks) => {
        const scope = { sessionId: "unused", runId: randomUUID() };
        await callbacks.started(scope);
        return { ...scope, status: "completed" };
      },
    }),
  });
  const store = new BotStore(botsDb);
  cleanups.push(() => store.close());

  const engine = port.engine("alice", { runtimeId: "custom-codex", model: "gpt-custom" }, root, "bot-chat");

  // 1. Create Gen 1 -> capture bindingId B1 -> verify same-generation duplicate queueChatEngineCleanup coalesces to 1 row.
  let b1: string | undefined;
  await engine.run(
    { persistent: true, prompt: "gen1", instructions: "test", tools: [] },
    {
      signal: new AbortController().signal,
      session: (_id, bindingId) => {
        b1 = bindingId;
      },
      started: () => {},
      event: () => {},
      call: async () => ({ success: true, text: "ok" }),
    },
  );
  expect(b1).toBeDefined();
  await queueChatEngineCleanup(
    store.workspace,
    "alice",
    "bot-ctrl",
    "reused-r10-ctrl",
    "gpt-custom",
    "custom-codex",
    b1,
  );
  await queueChatEngineCleanup(
    store.workspace,
    "alice",
    "bot-ctrl",
    "reused-r10-ctrl",
    "gpt-custom",
    "custom-codex",
    b1,
  );
  const queued = await store.workspace.list("alice", "cleanup", { botId: "bot-ctrl", limit: 20 });
  expect(queued).toHaveLength(1);
  expect(queued[0]!.id).toBe(`bot-ctrl:engine:b:${b1}`);

  // 2. Delete Gen 1 -> creates deleted-binding proof for B1.
  const c1 = randomUUID();
  await engine.forget!("reused-r10-ctrl", { cleanupId: c1, bindingId: b1 });
  expect(forgotten).toEqual(["reused-r10-ctrl"]);
  expect(await metadata.read(appSessionDeletedBindingKey("alice", b1!))).not.toBeNull();

  // 3. Create Gen 2 reusing the exact same native session ID -> gets B2 !== B1.
  let b2: string | undefined;
  await engine.run(
    { persistent: true, prompt: "gen2", instructions: "test", tools: [] },
    {
      signal: new AbortController().signal,
      session: (_id, bindingId) => {
        b2 = bindingId;
      },
      started: () => {},
      event: () => {},
      call: async () => ({ success: true, text: "ok" }),
    },
  );
  expect(b2).toBeDefined();
  expect(b2).not.toBe(b1);

  // 4. Starting ANOTHER new session (!input.sessionId) that returns the already-active native ID must fail with conflict (no B2 hijack).
  await expect(
    engine.run(
      { persistent: true, prompt: "hijack", instructions: "test", tools: [] },
      {
        signal: new AbortController().signal,
        started: () => {},
        event: () => {},
        call: async () => ({ success: true, text: "ok" }),
      },
    ),
  ).rejects.toMatchObject({ code: "conflict" });

  // 5. Forged/unverified bindingId fails closed with conflict and ZERO provider deletes; active B2 remains intact.
  await expect(
    engine.forget!("reused-r10-ctrl", { cleanupId: randomUUID(), bindingId: "forged-binding-id" }),
  ).rejects.toMatchObject({ code: "conflict" });
  expect(forgotten).toEqual(["reused-r10-ctrl"]);

  // 6. Even if B1's deleted-binding proof is pruned (>24h later), attempting to delete B1 while B2 is active still fails closed with conflict!
  const proofKey = appSessionDeletedBindingKey("alice", b1!);
  const proofRow = await metadata.read(proofKey);
  expect(proofRow).not.toBeNull();
  await metadata.transaction(async (tx) => {
    await tx.remove(proofKey, proofRow!.revision);
  });
  await expect(engine.forget!("reused-r10-ctrl", { cleanupId: randomUUID(), bindingId: b1 })).rejects.toMatchObject({
    code: "conflict",
  });
  expect(forgotten).toEqual(["reused-r10-ctrl"]);
  expect((await readApplicationSessionBinding(metadata, "alice", "reused-r10-ctrl"))?.bindingId).toBe(b2);
});

async function runLateResumedBindingCallbackScenario(mode: "codex" | "custom-codex") {
  const root = await temporaryDir(`panda-b2-r11-${mode}-`);
  const harnessDb = join(root, "harness.sqlite");
  const botsDb = join(root, "bots.sqlite");
  const alice = { owner: "alice", administrator: true };

  const forgotten: string[] = [];
  const runInputs: Array<{ sessionId?: string; bindingId?: string }> = [];
  let runCount = 0;
  let turn2EnteredResolve!: () => void;
  const turn2Entered = new Promise<void>((resolve) => {
    turn2EnteredResolve = resolve;
  });
  let releaseTurn2FirstCallback!: () => void;
  const turn2CallbackGate = new Promise<void>((resolve) => {
    releaseTurn2FirstCallback = resolve;
  });
  let turn2DoneResolve!: () => void;
  const turn2Done = new Promise<void>((resolve) => {
    turn2DoneResolve = resolve;
  });
  const turn2CallbackErrors: unknown[] = [];

  const makeMockEngine = (id: string) => ({
    id,
    persistentSession: true,
    forget: async (sessionId: string) => {
      forgotten.push(sessionId);
    },
    run: async (
      input: { sessionId?: string; bindingId?: string },
      callbacks: {
        session?: (sessionId: string) => Promise<void> | void;
        started: (scope: { sessionId: string; runId: string }) => Promise<void> | void;
        event?: (event: ApplicationVisibleEvent) => Promise<void> | void;
      },
    ) => {
      runCount += 1;
      const currentRun = runCount;
      runInputs.push({ sessionId: input.sessionId, bindingId: input.bindingId });
      const sessionId = `reused-r11-${mode}`;
      const runId = randomUUID();
      if (currentRun === 2) {
        // Resumed Gen 1 turn pauses BEFORE emitting its very first binding callback (session/started).
        turn2EnteredResolve();
        await turn2CallbackGate;
        try {
          try {
            await callbacks.session?.(sessionId);
          } catch (error) {
            turn2CallbackErrors.push(error);
          }
          try {
            await callbacks.started({ sessionId, runId });
          } catch (error) {
            turn2CallbackErrors.push(error);
          }
        } finally {
          turn2DoneResolve();
        }
        return { sessionId, runId, status: "interrupted" as const };
      }
      await callbacks.session?.(sessionId);
      await callbacks.started({ sessionId, runId });
      await callbacks.event?.({
        kind: "message",
        id: randomUUID(),
        text: currentRun === 1 ? "Gen 1 reply 1" : currentRun === 3 ? "Gen 2 reply 1" : "Gen 2 reply 2",
        complete: true,
      });
      return { sessionId, runId, status: "completed" as const };
    },
  });

  const stubInfo: HarnessAgentInfo = {
    catalogPhase: "initialize",
    protocol: "codex/app-server",
    capabilities: {
      text: true,
      imageInput: false,
      fileInput: false,
      tools: true,
      permissions: true,
      permissionModes: ["ask", "always-approve"],
      load: true,
      models: true,
      imageGeneration: "unknown",
    },
    models: [{ id: "gpt-custom", name: "GPT Custom", isDefault: true, efforts: [] }],
    currentModel: "gpt-custom",
    commands: [],
  };

  const rawProfiles = harnessProfiles(root, mockDriver, {
    PATH: process.env.PATH,
    PANDA_FORCE_APP_SERVER_MODE: "isolated",
    PANDA_FORCE_HARNESS_PROFILES: "[]",
    ...(mode === "custom-codex"
      ? {
          PANDA_FORCE_CODEX_HARNESS_PROFILES: JSON.stringify([
            { id: "custom-codex", name: "Custom Codex Socket", socketPath: join(root, "custom-codex.sock") },
          ]),
        }
      : {}),
  });
  const profiles = rawProfiles.map((profile) =>
    profile.id === "custom-codex"
      ? {
          ...profile,
          applicationEngine: () => makeMockEngine("custom-codex"),
          factory: {
            create: async (): Promise<HarnessAgent> => ({
              initialize: async () => stubInfo,
              create: async (cwd) => ({ id: "custom-native", cwd, info: stubInfo }),
              load: async (id, cwd) => ({ id, cwd, info: stubInfo }),
              prompt: async () => ({ stopReason: "complete" }),
              cancel: async () => {},
              respondPermission: async () => {},
              close: async () => {},
            }),
          },
        }
      : profile,
  );

  const metadata = new SQLiteHarnessMetadata(harnessDb);
  cleanups.push(() => metadata.close());
  const registry = new HarnessRegistry(metadata, profiles);
  await registry.initialize();
  const port = applicationRuntimes({
    registry,
    scratchRoot: join(root, "scratch"),
    principal: async () => alice,
    codex: () => makeMockEngine("codex"),
  });
  const store1 = new BotStore(botsDb);
  const service1 = new BotChatService(store1);
  const worker1 = new BotChatWorker(
    store1,
    (b) => port.engine(b.owner, b, root, "bot-chat"),
    () => root,
  );
  const store2 = new BotStore(botsDb);
  const service2 = new BotChatService(store2);
  const worker2 = new BotChatWorker(
    store2,
    (b) => port.engine(b.owner, b, root, "bot-chat"),
    () => root,
  );
  let stopped = false;
  cleanups.push(async () => {
    stopped = true;
    releaseTurn2FirstCallback();
    await worker1.close();
    await worker2.close();
    store1.close();
    store2.close();
  });

  const bot = store1.createBot("alice", {
    name: `R11 Bot (${mode})`,
    code: `r11-bot-${mode}`,
    runtimeId: mode,
    model: mode === "codex" ? "gpt-legacy" : "gpt-custom",
  });

  // 1. Gen 1 Turn 1 completes normally and persists session binding B1.
  await service1.send("alice", bot.id, { requestId: randomUUID(), generation: 1, text: "Gen 1 turn 1" });
  await worker1.tick();
  for (let i = 0; i < 200; i++) {
    if (stopped) throw new Error("Stopped");
    if (!(await service1.snapshot("alice", bot.id)).busy) break;
    await Bun.sleep(5);
  }
  const sessionId = `reused-r11-${mode}`;
  const binding1 = await readApplicationSessionBinding(metadata, "alice", sessionId);
  expect(binding1?.bindingId).toBeDefined();

  // 2. Gen 1 Turn 2 starts resuming sessionId (with binding1) on Worker 1 and pauses before its first callback.
  await service1.send("alice", bot.id, { requestId: randomUUID(), generation: 1, text: "Gen 1 turn 2 resume" });
  void worker1.tick();
  await turn2Entered;
  expect(runInputs[1]).toEqual({ sessionId, bindingId: binding1!.bindingId });

  // 3. User clears Gen 1; Worker 2 deletes Gen 1 remotely and empties the cleanup queue.
  await service2.clear("alice", bot.id, { requestId: randomUUID(), generation: 1 });
  await worker2.tick();
  for (let i = 0; i < 200; i++) {
    if (stopped) throw new Error("Stopped");
    if ((await store2.workspace.list("alice", "cleanup", { botId: bot.id, limit: 20 })).length === 0) break;
    await Bun.sleep(5);
  }
  expect(forgotten).toEqual([sessionId]);
  expect(await readApplicationSessionBinding(metadata, "alice", sessionId)).toBeNull();

  // 4. Gen 2 starts on Worker 2, reuses the exact same native sessionId (new binding B2), and replies.
  await service2.send("alice", bot.id, { requestId: randomUUID(), generation: 2, text: "Gen 2 msg 1" });
  await worker2.tick();
  for (let i = 0; i < 200; i++) {
    if (stopped) throw new Error("Stopped");
    if (!(await service2.snapshot("alice", bot.id)).busy) break;
    await Bun.sleep(5);
  }
  const binding2 = await readApplicationSessionBinding(metadata, "alice", sessionId);
  expect(binding2?.bindingId).toBeDefined();
  expect(binding2?.bindingId).not.toBe(binding1?.bindingId);

  // 5. Release Gen 1 Turn 2's late first binding callbacks (session + started): BOTH must reject with conflict
  // and enqueue ZERO cleanup rows for Gen 2's B2!
  releaseTurn2FirstCallback();
  await turn2Done;
  await worker2.tick();
  expect(turn2CallbackErrors).toHaveLength(2);
  expect(turn2CallbackErrors[0]).toMatchObject({ code: "conflict" });
  expect(turn2CallbackErrors[1]).toMatchObject({ code: "conflict" });
  expect(await store2.workspace.list("alice", "cleanup", { botId: bot.id, limit: 20 })).toHaveLength(0);
  expect(forgotten).toEqual([sessionId]);
  expect((await readApplicationSessionBinding(metadata, "alice", sessionId))?.bindingId).toBe(binding2?.bindingId);

  // 6. Gen 2 continues chatting cleanly by resuming its native session with B2.
  await service2.send("alice", bot.id, { requestId: randomUUID(), generation: 2, text: "Gen 2 msg 2" });
  await worker2.tick();
  for (let i = 0; i < 200; i++) {
    if (stopped) throw new Error("Stopped");
    if (!(await service2.snapshot("alice", bot.id)).busy) break;
    await Bun.sleep(5);
  }
  const snap = await service2.snapshot("alice", bot.id);
  expect(runInputs[3]).toEqual({ sessionId, bindingId: binding2!.bindingId });
  expect(
    snap.messages.some((m) => m.role === "assistant" && m.text === "Gen 2 reply 2" && m.status === "complete"),
  ).toBe(true);
  expect(forgotten).toEqual([sessionId]);
}

test("B2-R11-01a: late first binding callback from an in-flight resumed chat turn cleared mid-flight never deletes active Gen 2 on default Codex", async () => {
  await runLateResumedBindingCallbackScenario("codex");
});

test("B2-R11-01b: late first binding callback from an in-flight resumed chat turn cleared mid-flight never deletes active Gen 2 on custom Socket", async () => {
  await runLateResumedBindingCallbackScenario("custom-codex");
});

test("B2-R11-01c: resumed run rejects stale bindingId before provider dispatch and never resurrects deleted bindings", async () => {
  const root = await temporaryDir("panda-b2-r11-ctrl-");
  const metadata = new SQLiteHarnessMetadata(join(root, "harness.sqlite"));
  cleanups.push(() => metadata.close());
  const profiles = harnessProfiles(root, mockDriver, {
    PATH: process.env.PATH,
    PANDA_FORCE_APP_SERVER_MODE: "isolated",
    PANDA_FORCE_HARNESS_PROFILES: "[]",
  });
  const registry = new HarnessRegistry(metadata, profiles);
  await registry.initialize();
  const alice = { owner: "alice", administrator: true };

  let providerRunCount = 0;
  let enteredSecondRunResolve!: () => void;
  const enteredSecondRun = new Promise<void>((resolve) => {
    enteredSecondRunResolve = resolve;
  });
  let releaseSecondRun!: () => void;
  const secondRunGate = new Promise<void>((resolve) => {
    releaseSecondRun = resolve;
  });

  const port = applicationRuntimes({
    registry,
    scratchRoot: join(root, "scratch"),
    principal: async () => alice,
    codex: () => ({
      id: "codex",
      persistentSession: true,
      forget: async () => {},
      run: async (_input, callbacks) => {
        providerRunCount += 1;
        const sessionId = "reused-r11-ctrl";
        const runId = randomUUID();
        if (providerRunCount === 2) {
          enteredSecondRunResolve();
          await secondRunGate;
        }
        await callbacks.session?.(sessionId);
        await callbacks.started({ sessionId, runId });
        return { sessionId, runId, status: "completed" as const };
      },
    }),
  });
  cleanups.push(() => releaseSecondRun());

  const engine = port.engine("alice", { runtimeId: "codex", model: "gpt-legacy" }, root, "bot-chat");

  // 1. Create Gen 1 -> capture bindingId B1.
  let b1: string | undefined;
  await engine.run(
    { persistent: true, prompt: "gen1", instructions: "test", tools: [] },
    {
      signal: new AbortController().signal,
      session: (_id, bindingId) => {
        b1 = bindingId;
      },
      started: () => {},
      event: () => {},
      call: async () => ({ success: true, text: "ok" }),
    },
  );
  expect(b1).toBeDefined();

  // 2. Start resumed Turn 2 (pauses before first callback), delete Gen 1 (no Gen 2 yet), then release Turn 2:
  // must reject with notFound and NOT resurrect a zombie app-session binding!
  const turn2Promise = engine.run(
    {
      persistent: true,
      sessionId: "reused-r11-ctrl",
      bindingId: b1,
      prompt: "resume",
      instructions: "test",
      tools: [],
    },
    {
      signal: new AbortController().signal,
      started: () => {},
      event: () => {},
      call: async () => ({ success: true, text: "ok" }),
    },
  );
  await enteredSecondRun;
  await engine.forget!("reused-r11-ctrl", { cleanupId: randomUUID(), bindingId: b1 });
  expect(await readApplicationSessionBinding(metadata, "alice", "reused-r11-ctrl")).toBeNull();
  releaseSecondRun();
  await expect(turn2Promise).rejects.toMatchObject({ code: "notFound" });
  expect(await readApplicationSessionBinding(metadata, "alice", "reused-r11-ctrl")).toBeNull();

  // 3. Create Gen 2 (B2); resuming with stale B1 must reject with conflict BEFORE invoking provider!
  let b2: string | undefined;
  await engine.run(
    { persistent: true, prompt: "gen2", instructions: "test", tools: [] },
    {
      signal: new AbortController().signal,
      session: (_id, bindingId) => {
        b2 = bindingId;
      },
      started: () => {},
      event: () => {},
      call: async () => ({ success: true, text: "ok" }),
    },
  );
  expect(b2).toBeDefined();
  expect(b2).not.toBe(b1);

  const beforeStaleResume = providerRunCount;
  await expect(
    engine.run(
      {
        persistent: true,
        sessionId: "reused-r11-ctrl",
        bindingId: b1,
        prompt: "stale resume",
        instructions: "test",
        tools: [],
      },
      {
        signal: new AbortController().signal,
        started: () => {},
        event: () => {},
        call: async () => ({ success: true, text: "ok" }),
      },
    ),
  ).rejects.toMatchObject({ code: "conflict" });
  expect(providerRunCount).toBe(beforeStaleResume);
});

test("B2-R11-02: unverified legacy cleanup blocks without adopting a replacement chat binding and keeps its identity across retry", async () => {
  const root = await temporaryDir("panda-b2-legacy-cleanup-");
  const metadata = new SQLiteHarnessMetadata(join(root, "harness.sqlite"));
  cleanups.push(() => metadata.close());
  const registry = new HarnessRegistry(
    metadata,
    harnessProfiles(root, mockDriver, {
      PANDA_FORCE_APP_SERVER_MODE: "isolated",
      PANDA_FORCE_HARNESS_PROFILES: "[]",
    }),
  );
  await registry.initialize();
  let providerDeletes = 0;
  let loseLegacyResponse = true;
  const native: import("../../src/shared/engine/application-tools.js").ApplicationToolEngine = {
    id: "codex",
    persistentSession: true,
    async run(input, callbacks) {
      const scope = { sessionId: input.sessionId ?? "reused-upgrade-session", runId: randomUUID() };
      await callbacks.session?.(scope.sessionId);
      await callbacks.started(scope);
      await callbacks.call({
        ...scope,
        callId: randomUUID(),
        name: "panda_bot_chat_reply",
        arguments: { text: "Visible reply" },
      });
      return { ...scope, status: "completed" };
    },
    async forget() {
      providerDeletes++;
      if (loseLegacyResponse) {
        loseLegacyResponse = false;
        throw new Error("Legacy delete response lost after provider success");
      }
    },
  };
  const port = applicationRuntimes({
    registry,
    scratchRoot: root,
    principal: async () => ({ owner: "alice", administrator: true }),
    codex: () => native,
  });
  const store = new BotStore(join(root, "bots.sqlite"));
  const peer = new BotStore(join(root, "bots.sqlite"));
  cleanups.push(
    () => store.close(),
    () => peer.close(),
  );
  let offset = 0;
  const now = () => Date.now() + offset;
  const legacy = new BotChatWorker(
    store,
    () => native,
    () => root,
    undefined,
    now,
  );
  const current = new BotChatWorker(
    peer,
    (bot) => port.engine(bot.owner, bot, root, "bot-chat"),
    () => root,
    undefined,
    now,
  );
  cleanups.push(
    () => legacy.close(),
    () => current.close(),
  );
  const service = new BotChatService(store);
  const upgraded = new BotChatService(peer);
  const bot = store.createBot("alice", { name: "Legacy Bot", code: "legacy-binding", runtimeId: "codex" });
  const { waitFor } = await import("../support/app-fixture.mjs");
  const idle = async () => !(await upgraded.snapshot("alice", bot.id)).busy;
  await service.send("alice", bot.id, { requestId: randomUUID(), generation: 1, text: "Before upgrade" });
  await legacy.tick();
  await waitFor(idle, 1000);
  await service.clear("alice", bot.id, { requestId: randomUUID(), generation: 1 });
  await legacy.tick();
  const prior = await waitFor(
    async () =>
      (await store.workspace.list<BotChatCleanup>("alice", "cleanup", { botId: bot.id })).find(
        (row) => row.data.type === "engine" && row.state === "pending" && row.data.attempts === 1,
      ),
    1000,
  );
  await legacy.close();
  expect(providerDeletes).toBe(1);
  expect(await readApplicationSessionBinding(metadata, "alice", "reused-upgrade-session")).toBeNull();
  // Previous releases persisted neither bindingId nor cleanupId.
  const oldData = { ...(prior.data as Record<string, unknown>) };
  delete oldData.cleanupId;
  expect(oldData.bindingId).toBeUndefined();
  expect(
    await store.workspace.batch("alice", {
      checks: [{ kind: prior.kind, id: prior.id, version: prior.version }],
      puts: [
        {
          kind: prior.kind,
          id: prior.id,
          botId: bot.id,
          state: "pending",
          dueAt: prior.dueAt,
          expiresAt: null,
          data: oldData,
        },
      ],
    }),
  ).toBe(true);
  await upgraded.send("alice", bot.id, { requestId: randomUUID(), generation: 2, text: "After upgrade" });
  await current.tick();
  await waitFor(idle, 1000);
  const replacement = await readApplicationSessionBinding(metadata, "alice", "reused-upgrade-session");
  expect(replacement?.bindingId).toBeDefined();
  offset = 10000;
  await current.tick();
  const blocked = await waitFor(
    async () =>
      (await peer.workspace.list<{ cleanupId?: string }>("alice", "cleanup", { botId: bot.id, state: "blocked" }))[0],
    1000,
  );
  expect(blocked.data.cleanupId).toBeDefined();
  expect(providerDeletes).toBe(1);
  expect((await readApplicationSessionBinding(metadata, "alice", "reused-upgrade-session"))?.bindingId).toBe(
    replacement?.bindingId,
  );
  expect((await upgraded.snapshot("alice", bot.id)).cleanup).toBe("blocked");
  await current.retryCleanup("alice", bot.id);
  await waitFor(
    async () => (await peer.workspace.list("alice", "cleanup", { botId: bot.id, state: "blocked" })).length === 1,
    1000,
  );
  expect(
    (await peer.workspace.get<{ cleanupId: string }>("alice", { kind: "cleanup", id: blocked.id }))?.data.cleanupId,
  ).toBe(blocked.data.cleanupId);
  await upgraded.send("alice", bot.id, { requestId: randomUUID(), generation: 2, text: "Continue safely" });
  await current.tick();
  await waitFor(idle, 1000);
  expect(providerDeletes).toBe(1);
  expect((await readApplicationSessionBinding(metadata, "alice", "reused-upgrade-session"))?.bindingId).toBe(
    replacement?.bindingId,
  );
});

test("B2-R11-02: legacy cleanup reuses its receipt, permits absent-binding backfill and fences a new binding inside the transaction", async () => {
  const root = await temporaryDir("panda-b2-cleanup-adoption-");
  const metadata = new SQLiteHarnessMetadata(join(root, "harness.sqlite"));
  cleanups.push(() => metadata.close());
  const registry = new HarnessRegistry(
    metadata,
    harnessProfiles(root, mockDriver, {
      PANDA_FORCE_APP_SERVER_MODE: "isolated",
      PANDA_FORCE_HARNESS_PROFILES: "[]",
    }),
  );
  await registry.initialize();
  let providerDeletes = 0;
  const port = applicationRuntimes({
    registry,
    scratchRoot: root,
    principal: async () => ({ owner: "alice", administrator: true }),
    codex: () => ({
      id: "codex",
      persistentSession: true,
      run: async () => ({ sessionId: "unused", runId: "unused", status: "interrupted" }),
      forget: async () => {
        providerDeletes++;
      },
    }),
  });
  const engine = port.engine("alice", { runtimeId: "codex" }, root, "bot-chat");
  const bindingId = await writeApplicationSessionBinding(metadata, {
    owner: "alice",
    sessionId: "known-session",
    runtimeId: "codex",
    profileId: "codex",
    purpose: "bot-chat",
  });
  expect(bindingId).toBeDefined();
  for (const unverified of [null, "", "  "]) {
    await expect(
      engine.forget!("known-session", { cleanupId: randomUUID(), bindingId: unverified }),
    ).rejects.toMatchObject({
      code: "conflict",
      cleanupOwnershipUnverified: true,
    });
  }
  expect(providerDeletes).toBe(0);
  const cleanupId = randomUUID();
  await engine.forget!("known-session", { cleanupId, bindingId });
  // A verified receipt proves the operation's generation even when its caller did not store bindingId.
  await engine.forget!("known-session", { cleanupId, bindingId: null });
  expect(providerDeletes).toBe(1);
  // A trusted pre-upgrade Codex record can still be cleaned when no tracked session occupies that ID.
  await engine.forget!("unbound-legacy", { cleanupId: randomUUID(), bindingId: null, allowLegacyBackfill: true });
  expect(providerDeletes).toBe(2);
  expect(await readApplicationSessionBinding(metadata, "alice", "unbound-legacy")).toBeNull();

  const read = metadata.read.bind(metadata);
  let replacementId: string | undefined;
  metadata.read = async (id) => {
    const row = await read(id);
    if (id === appSessionKey("alice", "racing-legacy") && !replacementId) {
      expect(row).toBeNull();
      replacementId = await writeApplicationSessionBinding(metadata, {
        owner: "alice",
        sessionId: "racing-legacy",
        runtimeId: "codex",
        profileId: "codex",
        purpose: "bot-chat",
      });
    }
    return row;
  };
  try {
    await expect(
      engine.forget!("racing-legacy", {
        cleanupId: randomUUID(),
        bindingId: null,
        allowLegacyBackfill: true,
      }),
    ).rejects.toMatchObject({ code: "conflict", cleanupOwnershipUnverified: true });
  } finally {
    metadata.read = read;
  }
  expect(replacementId).toBeDefined();
  expect(providerDeletes).toBe(2);
  expect((await readApplicationSessionBinding(metadata, "alice", "racing-legacy"))?.bindingId).toBe(replacementId);
});

test("B2 client: legacy Codex browser adapter keeps native thread recovery/usage intact and unifies managed vs legacy start rules", async () => {
  const codexView: HarnessRuntimeView = {
    id: LEGACY_CODEX_RUNTIME_ID,
    name: "Codex",
    kind: "codex",
    profileId: "codex",
    enabled: true,
    revision: 1,
    defaultModel: null,
    defaultEffort: null,
    access: "administrators",
    createdAt: 1,
    updatedAt: 1,
    deployment: "local",
    status: "ready",
    isDefault: true,
    models: [],
    capabilities: {
      text: true,
      imageInput: true,
      fileInput: true,
      tools: true,
      permissions: true,
      permissionModes: ["ask", "full-access"],
      load: true,
      models: true,
      imageGeneration: "unknown",
    },
  };
  const grokView: HarnessRuntimeView = {
    ...codexView,
    id: "grok-local",
    name: "Grok Local",
    kind: "grok-build",
    profileId: "grok-local",
    isDefault: false,
  };
  const catalog: HarnessCatalog = {
    revision: 1,
    defaultRuntimeId: "codex",
    canManage: true,
    profiles: [],
    runtimes: [codexView, grokView],
  };
  const managedId = "11111111-1111-4111-8111-111111111111";
  const snapshots = {
    get(id: string) {
      return id === managedId ? ({ conversation: { runtimeId: "grok-local" } } as never) : undefined;
    },
  };

  // Legacy native thread stays on "codex" context; managed thread maps to "harness:<runtimeId>".
  expect(selectConversationRuntime(catalog, "native-thread-1", "grok-local", snapshots)?.id).toBe("codex");
  expect(selectConversationRuntime(catalog, `harness:${managedId}`, "codex", snapshots)?.id).toBe("grok-local");
  expect(legacySessionModelContext("native-thread-1", snapshots)).toBe("codex");
  expect(legacySessionModelContext(`harness:${managedId}`, snapshots)).toBe("harness:grok-local");
  expect(defaultConversationRuntimeId("", catalog)).toBe("codex");

  const summary = { id: `harness:${managedId}`, threadSettings: { runtimeContext: "harness:grok-local" } };
  expect(selectConversationRuntime(catalog, summary, "codex", { get: () => undefined })?.id).toBe("grok-local");
  expect(selectConversationRuntime(catalog, { id: summary.id }, "codex", { get: () => undefined })).toBeUndefined();
  // Cold-start consistency before catalog loads (selectedRuntimeId=""): neither controls nor model sync treats empty selection as non-Codex.
  expect(isManagedConversationControls({ activeThreadId: undefined, selectedRuntimeId: "" })).toBe(false);
  expect(isManagedModelSync({ activeThreadId: undefined, selectedRuntimeId: "", memoryModeSelected: false })).toBe(
    false,
  );
  expect(conversationModelContext({ activeThreadId: undefined, selectedRuntimeId: "", runtime: codexView })).toBe(
    "codex",
  );
  expect(
    isManagedHarnessAvailable({
      activeThreadId: undefined,
      selectedRuntimeId: "grok-local",
      runtime: grokView,
      memoryModeSelected: false,
    }),
  ).toBe(true);
  expect(
    isManagedHarnessAvailable({
      activeThreadId: undefined,
      selectedRuntimeId: "codex",
      runtime: codexView,
      memoryModeSelected: false,
    }),
  ).toBe(false);

  // Permission controls preserve legacy "codex" owner when unmanaged.
  const prefs = new HarnessPermissionPreferences((k) => k, {
    capture: () => ({
      id: null,
      sessionId: "native-thread-1",
      runtime: codexView,
      managed: false,
      conversation: undefined,
    }),
    save: async () => {},
    changed: () => {},
  });
  expect(
    prefs.controls({ sessionId: "", model: "", effort: "", permission: "ask", models: [], permissions: [] }).runtimeId,
  ).toBe("codex");

  // Direct fallback helper tests.
  const policyCalls: string[] = [];
  const policyApi = async <T>(path: string): Promise<T> => {
    policyCalls.push(path);
    return (path.includes("proj-memory-on") ? { write: false, recall: true } : { write: false, recall: false }) as T;
  };
  expect(
    await shouldFallbackToLegacyStart(policyApi, { runtimeId: "codex", projectId: "personal", privateStart: null }),
  ).toBe(true);
  expect(
    await shouldFallbackToLegacyStart(policyApi, { runtimeId: "codex", projectId: "proj-off", privateStart: null }),
  ).toBe(true);
  expect(
    await shouldFallbackToLegacyStart(policyApi, {
      runtimeId: "codex",
      projectId: "proj-memory-on",
      privateStart: null,
    }),
  ).toBe(false);
  expect(
    await shouldFallbackToLegacyStart(policyApi, {
      runtimeId: "codex",
      projectId: "personal",
      privateStart: "private",
    }),
  ).toBe(false);
  expect(
    await shouldFallbackToLegacyStart(policyApi, {
      runtimeId: "grok-local",
      projectId: "personal",
      privateStart: null,
    }),
  ).toBe(false);
  expect(policyCalls).toEqual(["/api/projects/proj-off/memory-policy", "/api/projects/proj-memory-on/memory-policy"]);

  // End-to-end createHarnessConversationRpc preserves legacy native thread/read & thread/start fallback while routing managed starts cleanly.
  let nextCalls = 0;
  const apiPosts: Array<{ path: string; body: unknown }> = [];
  let activeStartRuntime = "codex";
  let privateSelection: string | null = null;
  const rpc = createHarnessConversationRpc({
    api: (async (path: string, method?: string, body?: unknown) => {
      if (method === "POST") {
        apiPosts.push({ path, body });
        return {
          conversation: {
            id: "11111111-1111-4111-8111-111111111111",
            title: "Managed",
            cwd: "/tmp",
            runtimeId: activeStartRuntime,
            createdAt: 1,
            updatedAt: 2,
          },
          messages: [],
          run: null,
          runtime: activeStartRuntime === "codex" ? codexView : grokView,
          cursor: "1",
          history: { beforeBytes: 0, hasEarlier: false },
          permissions: [],
        };
      }
      return policyApi(path);
    }) as never,
    t: (k) => k,
    snapshots: {
      get: () => undefined,
      remember: () => {},
      forget: () => {},
      read: async () => {
        throw new Error("unexpected read");
      },
    },
    memoryMode: {
      startSelection: () => privateSelection,
      started: () => {},
      selected: () => Boolean(privateSelection),
      sync: () => {},
    } as never,
    permissions: {
      forNewConversation: () => ({ mode: () => "ask", committed: () => {} }),
    },
    turns: { send: async () => ({}) },
    present: () => ({ turns: [], history: {}, tokenUsage: undefined }) as never,
    readSignal: () => new AbortController().signal,
    runtime: () => undefined,
    modelCatalog: async () => ({ data: [] }),
    canStart: () => true,
    startRuntime: () => activeStartRuntime,
    sync: () => {},
    deleted: () => {},
  });

  // Legacy native thread read passes straight through to next() without hitting Harness API.
  const nativeRead = await rpc("thread/read", { threadId: "legacy-native-1" }, async () => {
    nextCalls++;
    return { thread: { id: "legacy-native-1", tokenUsage: { total: { totalTokens: 777 } } } };
  });
  expect(nativeRead).toEqual({ thread: { id: "legacy-native-1", tokenUsage: { total: { totalTokens: 777 } } } });
  expect(nextCalls).toBe(1);

  // Default codex + personal start falls back to native next().
  await rpc("thread/start", { pandaProjectId: "personal", cwd: "/tmp" }, async () => {
    nextCalls++;
    return { thread: { id: "legacy-started" } };
  });
  expect(nextCalls).toBe(2);
  expect(apiPosts).toHaveLength(0);

  // Default codex + memory-enabled project starts a managed Harness conversation.
  await rpc("thread/start", { pandaProjectId: "proj-memory-on", cwd: "/tmp" }, async () => {
    throw new Error("should not fallback to native");
  });
  expect(apiPosts).toHaveLength(1);

  // Default codex + private start starts a managed private Harness conversation.
  privateSelection = "personal";
  await rpc("thread/start", { pandaProjectId: "personal", cwd: "/tmp" }, async () => {
    throw new Error("should not fallback to native");
  });
  expect(apiPosts).toHaveLength(2);
  expect(apiPosts[1]?.body).toMatchObject({ runtimeId: "codex", memoryPrivate: true });

  // Non-Codex runtime always starts managed even in personal non-private space.
  privateSelection = null;
  activeStartRuntime = "grok-local";
  await rpc("thread/start", { pandaProjectId: "personal", cwd: "/tmp" }, async () => {
    throw new Error("should not fallback to native");
  });
  expect(apiPosts).toHaveLength(3);
  expect(apiPosts[2]?.body).toMatchObject({ runtimeId: "grok-local" });
});
