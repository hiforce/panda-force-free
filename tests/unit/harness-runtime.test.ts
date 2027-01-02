import { TurnMemoryBridge } from "../../src/server/harness/memory-bridge.js";
import { callMemoryTool, memoryResults } from "../../src/server/harness/memory-tool.js";
import { promptWithMemory } from "../../src/server/harness/memory-continuation.js";
import { memorySessionOperations } from "../../src/server/project-memory/session-operations.js";
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, readFile, readdir, rm, writeFile, mkdir, symlink, link, rename, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { SQLiteHarnessMetadata } from "../../src/server/harness/storage/sqlite.js";
import { JsonlHarnessHistory } from "../../src/server/harness/storage/history.js";
import { activeToolPermission } from "../../src/server/harness/adapters/active-tool-permission.js";
import { claudeAgent } from "../../src/server/harness/claude-profile.js";
import { AntigravityHarnessAgent } from "../../src/server/harness/adapters/antigravity.js";
import { ZCodeHarnessAgent } from "../../src/server/harness/adapters/zcode.js";
import { HarnessRegistry } from "../../src/server/harness/registry.js";
import { HarnessConversations, type HarnessConversationOptions } from "../../src/server/harness/conversations.js";
import type { StoredConversation } from "../../src/server/harness/conversation-state.js";
import { HarnessStdioTransport } from "../../src/server/harness/adapters/stdio.js";
import { acpTurnIdleTimeout } from "../../src/server/harness/adapters/turn-idle-timeout.js";
import type {
  HarnessAgent,
  HarnessAgentEvent,
  HarnessAgentInfo,
  HarnessPrompt,
} from "../../src/server/harness/ports.js";
import { HarnessError, HarnessPromptError, type HarnessPermissionMode } from "../../src/shared/harness/contracts.js";
import { sessionSkillContext } from "../../src/shared/session-skills.js";
import { HarnessDiagnostics } from "../../src/server/harness/diagnostics.js";
import { applicationRuntimes } from "../../src/server/harness/application.js";
import { attachmentInstructions } from "../../src/server/workspace/attachment-workspace.js";
import { createHarnessWorkspace } from "../../src/server/harness/workspaces.js";
import { allowsNativeOutputWrite, nativeOutputReader } from "../../src/server/engines/native-output-files.js";
import { createProjectMemory } from "../../src/server/project-memory/service.js";
import {
  memoryFixtureOrganizer,
  memoryFixturePolicy,
  runDueMemory,
  stageCompletedMemory,
} from "../support/memory-organization.js";
import type { ModelReviewPort } from "../../src/server/project-memory/model-review.js";
import { conversationKey, type MemoryConversation } from "../../src/server/project-memory/records.js";
import { decode, save } from "../../src/server/harness/records.js";
import { ProjectCatalog } from "../../src/server/projects/catalog.js";
import type { ProjectSessionMembership } from "../../src/server/conversation-history/session-membership.js";
import { harnessConversationId } from "../../src/shared/engine/session-reference.js";
import { serveHostAgent } from "../../src/server/harness/host.js";
const directories: string[] = [];
const cleanups: Array<() => Promise<unknown>> = [];
async function temporary() {
  const directory = await mkdtemp(join(tmpdir(), "panda-harness-"));
  directories.push(directory);
  return directory;
}
afterEach(async () => {
  for (const close of cleanups.splice(0)) await close();
  for (const directory of directories.splice(0)) await rm(directory, { recursive: true, force: true });
});
const administrator = { owner: "one", administrator: true };

test("operator profile assembly preserves provider order and host application boundaries", async () => {
  const { harnessProfiles } = await import("../../src/server/harness/profiles.js");
  const driver = {} as Parameters<typeof harnessProfiles>[1];
  const command = "/fixture/executor";
  const accountHome = "/fixture/account";
  const socketPath = "/fixture/executor.sock";
  const zcode = { providerId: "fixture", model: "model", efforts: ["medium"], defaultEffort: "medium" };
  const env = {
    PANDA_FORCE_APP_SERVER_MODE: "isolated",
    PANDA_FORCE_GROK_COMMAND: "/bin/sh",
    PANDA_FORCE_CODEX_HARNESS_PROFILES: JSON.stringify([{ id: "custom-codex", name: " Custom Codex ", socketPath }]),
    PANDA_FORCE_ZCODE_HARNESS_PROFILES: JSON.stringify([
      {
        id: "local-zcode",
        name: "ZCode",
        command,
        builtinConfig: "/fixture/base.json",
        providerConfig: "/fixture/provider.json",
        ...zcode,
      },
    ]),
    PANDA_FORCE_ANTIGRAVITY_HARNESS_PROFILES: JSON.stringify([
      { id: "agy", name: "Antigravity", command, accountHome },
    ]),
    PANDA_FORCE_CLAUDE_CODE_HARNESS_PROFILES: JSON.stringify([
      { id: "claude", name: "Claude Code", command, claudeCommand: command, accountHome },
    ]),
    PANDA_FORCE_HOST_HARNESS_PROFILES: JSON.stringify([
      { id: "host-claude", name: "Claude Host", kind: "claude-code", socketPath },
      { id: "host-zcode", name: "ZCode Host", kind: "zcode", socketPath, ...zcode },
    ]),
    PANDA_FORCE_HARNESS_PROFILES: JSON.stringify([{ id: "grok", name: " Grok Build ", command, accountHome }]),
  };
  const profiles = harnessProfiles("/fixture/state", driver, env);
  expect(profiles.map(({ id }) => id)).toEqual([
    "codex",
    "custom-codex",
    "local-zcode",
    "agy",
    "claude",
    "host-claude",
    "host-zcode",
    "grok",
  ]);
  const byId = new Map(profiles.map((profile) => [profile.id, profile]));
  expect(byId.get("codex")?.applicationScopes).toEqual(["project-memory"]);
  expect(byId.get("custom-codex")).toMatchObject({ name: "Custom Codex", applicationEngine: expect.any(Function) });
  expect(byId.get("host-claude")).toMatchObject({
    hostSocket: true,
    isolatedApplicationWorkspace: true,
    applicationScopes: ["bots", "creation", "project-memory"],
  });
  expect(byId.get("host-zcode")?.applicationScopes).toBeUndefined();
  expect(byId.get("local-zcode")?.applicationScopes).toEqual(["bots", "creation", "project-memory"]);
  expect(byId.get("grok")).toMatchObject({ name: " Grok Build ", applicationScopes: ["project-memory"] });
  expect(
    harnessProfiles("/fixture/state", driver, { ...env, PANDA_FORCE_HARNESS_PROFILES: "[]" }).map(({ id }) => id),
  ).not.toContain("grok-build");
});

test("all installed host profile providers retain their native factory and restricted application capabilities", async () => {
  const { harnessProfiles } = await import("../../src/server/harness/profiles.js");
  const { installedHarnessTypes } = await import("../../src/server/plugins/harness-types.js");
  const driver = {} as Parameters<typeof harnessProfiles>[1];
  const kinds = installedHarnessTypes().map(({ kind }) => kind);
  const hostEntries = kinds.map((kind) => ({
    id: kind + "-host",
    name: kind,
    kind,
    socketPath: "/fixture/" + kind + ".sock",
    ...(kind === "zcode" ? { providerId: "fixture", model: "fixture-model" } : {}),
  }));
  const env = { PANDA_FORCE_APP_SERVER_MODE: "isolated", PANDA_FORCE_HARNESS_PROFILES: "[]" };
  const profiles = harnessProfiles("/fixture/state", driver, {
    ...env,
    PANDA_FORCE_HOST_HARNESS_PROFILES: JSON.stringify(hostEntries),
  });
  expect(profiles.map(({ id }) => id)).toEqual(["codex", ...hostEntries.map(({ id }) => id)]);
  for (const profile of profiles.slice(1)) {
    expect(profile).toMatchObject({ hostSocket: true, conversationOnly: true, deployment: "local" });
    expect(typeof profile.factory.create).toBe("function");
    if (profile.kind === "codex" || profile.kind === "claude-code")
      expect(profile.applicationScopes).toEqual(["bots", "creation", "project-memory"]);
    else expect(profile.applicationScopes).toBeUndefined();
    expect(typeof profile.applicationEngine === "function").toBe(profile.kind === "codex");
    expect(profile.isolatedApplicationWorkspace === true).toBe(profile.kind === "claude-code");
  }
  const scoped = {
    id: "agy-scoped",
    name: "Antigravity",
    kind: "antigravity",
    socketPath: "/fixture/agy.sock",
    applicationSocketPath: "/fixture/app.sock",
  };
  const scopedProfiles = harnessProfiles("/fixture/state", driver, {
    ...env,
    PANDA_FORCE_HOST_HARNESS_PROFILES: JSON.stringify([scoped]),
  });
  expect(scopedProfiles.find((p) => p.id === scoped.id)).toMatchObject({
    applicationMcpTransport: "workspace-socket",
    isolatedApplicationWorkspace: true,
    applicationScopes: ["creation", "bots", "project-memory"],
  });
  for (const bad of [
    { ...scoped, applicationSocketPath: scoped.socketPath },
    { ...hostEntries[0], kind: "unregistered" },
    { ...hostEntries[0], socketPath: "relative.sock" },
    { id: "zcode-invalid", name: "Invalid ZCode", kind: "zcode", socketPath: "/fixture/zcode.sock" },
  ]) {
    expect(() =>
      harnessProfiles("/fixture/state", driver, {
        ...env,
        PANDA_FORCE_HOST_HARNESS_PROFILES: JSON.stringify([bad]),
      }),
    ).toThrow();
  }
});

test("native output readers return only bounded originals within the captured runtime workspace", async () => {
  const root = await temporary();
  const directory = join(root, "workspace");
  await mkdir(directory);
  const read = await nativeOutputReader(directory);
  await writeFile(join(directory, "proof.html"), "<p>Native original</p>");
  await writeFile(join(root, "other.html"), "Private unrelated file");
  await symlink(join(root, "other.html"), join(directory, "symlink.html"));
  await link(join(root, "other.html"), join(directory, "hardlink.html"));
  expect((await read("proof.html")).toString()).toBe("<p>Native original</p>");
  expect(await allowsNativeOutputWrite(directory, "native.png")).toBe(true);
  await expect(read("../other.html")).rejects.toBeInstanceOf(HarnessError);
  await expect(read("../other.html")).rejects.toMatchObject({ code: "invalidInput" });
  await expect(read("symlink.html")).rejects.toMatchObject({
    name: "DocumentError",
    code: "outsideRoots",
    status: 403,
  });
  await expect(read("hardlink.html")).rejects.toMatchObject({ name: "DocumentError", code: "sourceUnavailable" });
  for (const name of ["../other.html", "symlink.html", "hardlink.html", join(root, "other.html")]) {
    await expect(read(name)).rejects.toThrow();
    expect(await allowsNativeOutputWrite(directory, name)).toBe(false);
  }
  await rename(directory, join(root, "retired"));
  await mkdir(directory);
  await writeFile(join(directory, "proof.html"), "Substitute file");
  await expect(read("proof.html")).rejects.toMatchObject({ code: "workspaceUnavailable" });
});

test("host Harness sockets run and resume native sessions with the credentials owned on the host", async () => {
  const directory = await temporary();
  await writeFile(join(directory, "signed-in"), "");
  await writeFile(join(directory, "auth.json"), JSON.stringify({ fixture: { access_token: "fixture" } }));
  const provider = join(directory, "zcode-provider.json");
  await writeFile(provider, "{}");
  const command = (name: string) => join(import.meta.dir, `../support/${name}.mjs`);
  const qwenHome = join(directory, "qwen-home");
  await mkdir(join(qwenHome, ".qwen"), { recursive: true, mode: 0o700 });
  await writeFile(
    join(qwenHome, ".qwen/settings.json"),
    JSON.stringify({
      modelProviders: { openai: [{ id: "qwen-fixture" }] },
      general: { enableAutoUpdate: false },
      privacy: { usageStatisticsEnabled: false },
      agents: { crossSessionMessaging: false },
      tools: { workflowsEnabled: false },
    }),
    { mode: 0o600 },
  );
  const baseEnv = { PATH: process.env.PATH, HOME: directory };
  const engines = [
    [
      "claude-code",
      "antigravity-acp-fixture",
      [],
      {
        ...baseEnv,
        CLAUDE_CODE_EXECUTABLE: command("antigravity-acp-fixture"),
        CLAUDE_AGENT_ACP_PROTOCOL: "v1",
        CLAUDE_CONFIG_DIR: join(directory, ".claude"),
      },
      "Claude reply",
    ],
    ["antigravity", "antigravity-acp-fixture", ["acp"], baseEnv, "Antigravity reply"],
    [
      "minimax-code",
      "antigravity-acp-fixture",
      ["acp"],
      { ...baseEnv, MINIMAX_DATA_DIR: directory },
      "MiniMax Code reply",
    ],
    ["grok-build", "grok-acp-fixture", ["agent", "stdio"], { ...baseEnv, GROK_HOME: directory }, "Grok fixture reply"],
    [
      "qwen-code",
      "qwen-acp-fixture",
      ["--acp", "--safe-mode", "--approval-mode", "default"],
      { ...baseEnv, HOME: qwenHome },
      "Qwen reply",
    ],
    [
      "zcode",
      "zcode-stdio-fixture",
      ["app-server", "--stdio"],
      { ...baseEnv, ZCODE_PERSONAL_PROVIDER_CONFIG_FILE: provider },
      "Fixture ZCode",
    ],
  ] as const;
  const profiles = await Promise.all(
    engines.map(async ([kind, name, args, env, reply]) => {
      const socketPath = join(directory, kind + ".sock");
      const service = await serveHostAgent({ socketPath, command: command(name), args: [...args], env });
      cleanups.push(service.close);
      expect((await stat(socketPath)).mode & 0o777).toBe(0o600);
      return {
        id: kind + "-host",
        name: kind,
        kind,
        socketPath,
        reply,
        ...(kind === "zcode" ? { providerId: "fixture", model: "zcode-fixture" } : {}),
      };
    }),
  );
  const { harnessProfiles } = await import("../../src/server/harness/profiles.js");
  const metadata = new SQLiteHarnessMetadata(join(directory, "host.sqlite"));
  cleanups.push(async () => metadata.close());
  const registry = new HarnessRegistry(
    metadata,
    harnessProfiles(directory, {} as Parameters<typeof harnessProfiles>[1], {
      PANDA_FORCE_HOST_HARNESS_PROFILES: JSON.stringify(profiles),
    }),
  );
  await registry.initialize();
  expect((await registry.catalog({ owner: "member", administrator: false })).runtimes).toEqual([]);
  let catalogDirectory = "";
  const port = applicationRuntimes({
    registry,
    scratchRoot: join(directory, "private-catalog"),
    async hostWorkspace() {
      const workspace = await createHarnessWorkspace(directory, "host-catalog-", true);
      catalogDirectory = workspace.cwd;
      return workspace;
    },
    principal: async (owner) => ({ owner, administrator: owner === administrator.owner }),
    codex: () => {
      throw Error("No Codex engine expected");
    },
  });
  const catalog = await port.discover(administrator.owner, "claude-code-host", true);
  expect(catalog.models.map(({ id }) => id)).toContain("claude-fixture");
  expect(catalogDirectory).toStartWith(join(directory, "host-catalog-"));
  await expect(stat(catalogDirectory)).rejects.toMatchObject({ code: "ENOENT" });
  await expect(port.discover("member", "claude-code-host", true)).rejects.toMatchObject({ code: "notFound" });
  for (const { id, reply } of profiles) {
    expect(registry.supportsApplication(id)).toBe(false);
    expect(registry.usesHostSocket(id)).toBe(true);
    const view = (await registry.catalog(administrator)).profiles.find((profile) => profile.id === id);
    expect(view).toBeDefined();
    expect(view).not.toHaveProperty("hostSocket");
    if (id === "antigravity-host") {
      const full = await registry.agent(administrator, id, "conversation", directory, {
        permissionMode: "full-access",
      });
      try {
        expect((await full.agent.initialize()).capabilities.permissionModes).toEqual(["ask", "full-access"]);
        const session = await full.agent.create(directory, { permissionMode: "full-access" });
        const events: HarnessAgentEvent[] = [];
        await full.agent.prompt(
          session,
          { text: "antigravity.approval", attachments: [], model: null, effort: null, operationId: "full-host" },
          async (event) => {
            events.push(event);
            if (event.type === "permission") await full.agent.respondPermission(event.id, null);
          },
        );
        expect(events).toContainEqual({ type: "text", text: "Fixture approval received." });
        expect(events.some((event) => event.type === "permission")).toBe(false);
        for (const reason of ["wrong-session", "persistent-only"]) {
          const denied: HarnessAgentEvent[] = [];
          await full.agent.prompt(
            session,
            { text: "antigravity.approval " + reason, attachments: [], model: null, effort: null, operationId: reason },
            async (event) => {
              denied.push(event);
              if (event.type === "permission") await full.agent.respondPermission(event.id, null);
            },
          );
          expect(denied).toContainEqual({ type: "text", text: "Fixture approval cancelled." });
        }
      } finally {
        await full.agent.close();
      }
    }
    const first = await registry.agent(administrator, id, "conversation", directory);
    let session: Awaited<ReturnType<typeof first.agent.create>>;
    try {
      session = await first.agent.create(directory);
      let output = "";
      await first.agent.prompt(
        session,
        { text: "Test host mode", attachments: [], model: null, effort: null, operationId: "host" },
        async (event) => {
          if (event.type === "text") output += event.text;
        },
      );
      expect(output).toContain(reply);
    } finally {
      await first.agent.close();
    }
    const second = await registry.agent(administrator, id, "conversation", directory);
    try {
      expect((await second.agent.load(session.id, directory)).id).toBe(session.id);
    } finally {
      await second.agent.close();
    }
  }
});

test("MiniMax Code discovers native settings and applies the selected permission on resume", async () => {
  const directory = await temporary();
  const accountHome = join(directory, "minimax-account");
  await mkdir(accountHome, { mode: 0o700 });
  const { harnessProfiles } = await import("../../src/server/harness/profiles.js");
  const metadata = new SQLiteHarnessMetadata(join(directory, "minimax.sqlite"));
  cleanups.push(async () => metadata.close());
  const registry = new HarnessRegistry(
    metadata,
    harnessProfiles(directory, {} as Parameters<typeof harnessProfiles>[1], {
      PATH: process.env.PATH,
      MINIMAX_API_KEY: "fixture-key-that-must-not-be-inherited",
      PANDA_FORCE_MINIMAX_CODE_HARNESS_PROFILES: JSON.stringify([
        {
          id: "minimax-code",
          name: "MiniMax Code",
          command: join(import.meta.dir, "../support/antigravity-acp-fixture.mjs"),
          accountHome,
        },
      ]),
    }),
  );
  await registry.initialize();
  expect(registry.supportsApplication("minimax-code", "bots")).toBe(false);
  expect(registry.supportsApplication("minimax-code", "creation")).toBe(false);
  await expect(registry.require({ owner: "member", administrator: false }, "minimax-code")).rejects.toMatchObject({
    code: "notFound",
  });
  await expect(registry.probe(administrator, "minimax-code", directory)).rejects.toMatchObject({
    code: "authentication",
  });
  await writeFile(join(accountHome, "signed-in"), "");
  const catalog = await registry.probe(administrator, "minimax-code", directory);
  expect(catalog.runtimes.find(({ id }) => id === "minimax-code")).toMatchObject({
    kind: "minimax-code",
    protocol: "acp/1",
    status: "ready",
    capabilities: { permissionModes: ["ask", "full-access"], imageInput: true, fileInput: false, load: true },
    models: [
      { id: "minimax-fixture", efforts: [{ id: "low" }, { id: "high" }] },
      { id: "minimax-fixture-pro" },
      {
        id: "m:minimax:MiniMax-M4:v:",
        efforts: ["default", "low", "medium", "high", "xhigh", "max"].map((id) => ({ id })),
      },
      { id: "m:minimax:MiniMax-M4:v:thinking" },
    ],
  });
  const first = await registry.agent(administrator, "minimax-code", "conversation", directory);
  cleanups.push(() => first.agent.close());
  await expect(first.agent.create(directory, { permissionMode: "always-approve" })).rejects.toMatchObject({
    code: "capabilityUnavailable",
  });
  const session = await first.agent.create(directory);
  const replies: string[] = [];
  const prompt = {
    text: "minimax.approval",
    attachments: [],
    model: "minimax-fixture",
    effort: "low",
    operationId: "minimax-turn",
  };
  await first.agent.prompt(session, { ...prompt, text: "minimax.mode" }, async (event) => {
    expect(event).toEqual({ type: "text", text: "default" });
  });
  await expect(
    first.agent.prompt(session, prompt, async (event) => {
      if (event.type === "permission") await first.agent.respondPermission(event.id, "yes");
      if (event.type === "text") replies.push(event.text);
    }),
  ).resolves.toMatchObject({ stopReason: "complete" });
  expect(replies).toEqual(["Fixture approval received."]);
  await first.agent.close();

  const resumed = await registry.agent(administrator, "minimax-code", "conversation", directory);
  cleanups.push(() => resumed.agent.close());
  const same = await resumed.agent.load(session.id, directory, { permissionMode: "full-access" });
  expect(same.id).toBe(session.id);
  await resumed.agent.prompt(same, { ...prompt, text: "minimax.mode" }, async (event) => {
    expect(event).toEqual({ type: "text", text: "bypassPermissions" });
  });
  const m4Replies: string[] = [];
  await expect(
    resumed.agent.prompt(
      same,
      { ...prompt, text: "minimax.m4", model: "m:minimax:MiniMax-M4:v:", effort: "high" },
      async (event) => {
        if (event.type === "text") m4Replies.push(event.text);
      },
    ),
  ).resolves.toMatchObject({ stopReason: "complete" });
  expect(m4Replies).toEqual(["m:minimax:MiniMax-M4:v:thinking / high"]);
  await expect(
    resumed.agent.prompt(same, { ...prompt, text: "minimax.hold" }, async (event) => {
      if (event.type === "activity") await resumed.agent.cancel(same);
    }),
  ).resolves.toEqual({ stopReason: "cancelled" });
});

async function verifyScopedBotDecision(registry: HarnessRegistry, directory: string, runtimeId: string, model: string) {
  const application = applicationRuntimes({
    registry,
    scratchRoot: join(directory, "applications"),
    principal: async () => administrator,
    codex() {
      throw Error("Unexpected Codex execution");
    },
  });
  const calls: string[] = [];
  const outcome = await application
    .engine(administrator.owner, { runtimeId, model, effort: "high" }, directory, "bots")
    .run(
      {
        instructions: "Follow Bot instructions",
        prompt: "Make one scoped decision.",
        tools: [{ name: "panda_bot_decide", description: "Decide", inputSchema: { type: "object" } }],
      },
      {
        signal: new AbortController().signal,
        started() {},
        async call({ name }) {
          calls.push(name);
          return { success: true, text: "allowed" };
        },
      },
    );
  expect(outcome.status).toBe("completed");
  expect(calls).toEqual(["panda_bot_decide"]);
}

test("Claude Code uses its native account, reports sign-in and resumes a conversation with approvals", async () => {
  const directory = await temporary();
  const accountHome = join(directory, "claude-account");
  await mkdir(accountHome, { mode: 0o700 });
  const { harnessProfiles } = await import("../../src/server/harness/profiles.js");
  const command = join(import.meta.dir, "../support/antigravity-acp-fixture.mjs");
  const metadata = new SQLiteHarnessMetadata(join(directory, "claude.sqlite"));
  cleanups.push(async () => metadata.close());
  const registry = new HarnessRegistry(
    metadata,
    harnessProfiles(directory, {} as Parameters<typeof harnessProfiles>[1], {
      PATH: process.env.PATH,
      ANTHROPIC_API_KEY: "fixture-key-that-must-not-be-inherited",
      CLAUDE_CODE_OAUTH_TOKEN: "fixture-token-that-must-not-be-inherited",
      PANDA_FORCE_CLAUDE_CODE_HARNESS_PROFILES: JSON.stringify([
        { id: "claude-code", name: "Claude Code", command, claudeCommand: command, accountHome },
      ]),
    }),
  );
  await registry.initialize();
  expect(registry.supportsApplication("claude-code")).toBe(false);
  await expect(registry.require({ owner: "member", administrator: false }, "claude-code")).rejects.toMatchObject({
    code: "notFound",
  });
  await expect(registry.probe(administrator, "claude-code", directory)).rejects.toMatchObject({
    code: "authentication",
  });
  expect((await registry.catalog(administrator)).runtimes.find((value) => value.id === "claude-code")?.status).toBe(
    "authentication",
  );
  await writeFile(join(accountHome, "signed-in"), "");
  const catalog = await registry.probe(administrator, "claude-code", directory);
  expect(catalog.runtimes.find((value) => value.id === "claude-code")).toMatchObject({
    kind: "claude-code",
    status: "ready",
    capabilities: { permissionModes: ["ask", "accept-edits", "plan"] },
    models: [
      { id: "claude-fixture", isDefault: true, efforts: [{ id: "low" }, { id: "high" }] },
      { id: "claude-fixture-pro", isDefault: false, efforts: [{ id: "medium" }, { id: "high" }] },
    ],
  });
  await verifyScopedBotDecision(registry, directory, "claude-code", "claude-fixture");
  const denied = await registry.agent(administrator, "claude-code", "conversation", directory);
  cleanups.push(() => denied.agent.close());
  await expect(denied.agent.create(directory, { permissionMode: "full-access" })).rejects.toMatchObject({
    code: "capabilityUnavailable",
  });
  await denied.agent.close();

  for (const [file, permissionMode, nativeMode] of [
    ["native-edit", "accept-edits", "acceptEdits"],
    ["native-plan", "plan", "plan"],
    ["native-auto", "always-approve", "auto"],
    ["native-deny", "deny-unapproved", "dontAsk"],
    ["native-full", "full-access", "bypassPermissions"],
  ] as const) {
    await writeFile(join(accountHome, file), "");
    const discovered = (await registry.probe(administrator, "claude-code", directory)).runtimes.find(
      ({ id }) => id === "claude-code",
    )!;
    expect(discovered.capabilities?.permissionModes).toContain(permissionMode);
    const opened = await registry.agent(administrator, "claude-code", "conversation", directory);
    cleanups.push(() => opened.agent.close());
    const model = "claude-fixture-pro";
    const session = await opened.agent.create(directory, { permissionMode, model });
    expect(session.info?.models.find(({ id }) => id === model)?.efforts.map(({ id }) => id)).toEqual([
      "medium",
      "high",
    ]);
    await expect(
      opened.agent.prompt(
        session,
        { text: "claude.mode", attachments: [], model, effort: "medium", operationId: file },
        async (event) => expect(event).toEqual({ type: "text", text: nativeMode }),
      ),
    ).resolves.toMatchObject({ stopReason: "complete" });
    await opened.agent.close();
  }
  const first = await registry.agent(administrator, "claude-code", "conversation", directory);
  cleanups.push(() => first.agent.close());
  const session = await first.agent.create(directory);
  const input = {
    text: "claude.approval",
    attachments: [],
    model: "claude-fixture",
    effort: "low",
    operationId: "first",
  };
  const events: HarnessAgentEvent[] = [];
  await expect(
    first.agent.prompt(session, input, async (event) => {
      events.push(event);
      if (event.type === "permission") await first.agent.respondPermission(event.id, "yes");
    }),
  ).resolves.toMatchObject({ stopReason: "complete", usage: { totalTokens: 25 } });
  expect(events.at(-1)).toEqual({ type: "text", text: "Fixture approval received." });
  await first.agent.close();
  const next = await registry.agent(administrator, "claude-code", "conversation", directory);
  cleanups.push(() => next.agent.close());
  const resumed = await next.agent.load(session.id, directory);
  expect(resumed.id).toBe(session.id);
  await expect(
    next.agent.prompt(resumed, { ...input, text: "Follow-up" }, async (event) => {
      expect(event).toEqual({ type: "text", text: "Claude reply (low)." });
    }),
  ).resolves.toMatchObject({ stopReason: "complete" });
});

test("Antigravity profiles isolate account homes and resume approved ACP turns with measured usage", async () => {
  const directory = await temporary();
  const primary = join(directory, "primary");
  const secondary = join(directory, "secondary");
  await Promise.all([mkdir(primary), mkdir(secondary)]);
  const { harnessProfiles } = await import("../../src/server/harness/profiles.js");
  const metadata = new SQLiteHarnessMetadata(join(directory, "antigravity.sqlite"));
  cleanups.push(async () => metadata.close());
  const registry = new HarnessRegistry(
    metadata,
    harnessProfiles(directory, {} as Parameters<typeof harnessProfiles>[1], {
      PATH: process.env.PATH,
      PANDA_FORCE_ANTIGRAVITY_HARNESS_PROFILES: JSON.stringify(
        [
          { id: "google-primary", name: "Google Primary", accountHome: primary },
          { id: "google-secondary", name: "Google Secondary", accountHome: secondary },
        ].map((profile) => ({ ...profile, command: join(import.meta.dir, "../support/antigravity-acp-fixture.mjs") })),
      ),
    }),
  );
  await registry.initialize();
  expect(registry.supportsApplication("google-primary")).toBe(false);
  await expect(registry.require({ owner: "member", administrator: false }, "google-primary")).rejects.toMatchObject({
    code: "notFound",
  });
  await expect(registry.probe(administrator, "google-primary", directory)).rejects.toMatchObject({
    code: "authentication",
  });
  await writeFile(join(primary, "signed-in"), "");
  await expect(
    registry.preview({ owner: "member", administrator: false }, "google-primary", directory),
  ).rejects.toMatchObject({ code: "forbidden" });
  const before = await registry.catalog(administrator);
  const preview = await registry.preview(administrator, "google-primary", directory);
  expect(preview.models.some((m) => m.id === "gemini-fixture")).toBe(true);
  expect((await registry.catalog(administrator)).runtimes.length).toBe(before.runtimes.length);
  const draft = {
    name: "Preview selection",
    enabled: true,
    access: "administrators" as const,
    profileId: "google-primary",
    defaultModel: "gemini-fixture",
    defaultEffort: null,
  };
  await expect(
    registry.create({ ...administrator, owner: "different" }, draft, crypto.randomUUID()),
  ).rejects.toMatchObject({ code: "invalidInput" });
  await expect(
    registry.create(administrator, { ...draft, defaultModel: "not-listed" }, crypto.randomUUID()),
  ).rejects.toMatchObject({ code: "invalidInput" });
  const created = await registry.create(administrator, draft, crypto.randomUUID());
  expect(created.catalog.runtimes.find((v) => v.id === created.receipt.runtimeId)).toMatchObject({
    defaultModel: "gemini-fixture",
    status: "ready",
  });
  const ready = await registry.probe(administrator, "google-primary", directory);
  expect(ready.runtimes.find((runtime) => runtime.id === "google-primary")?.status).toBe("ready");
  await expect(registry.probe(administrator, "google-secondary", directory)).rejects.toMatchObject({
    code: "authentication",
  });

  await verifyScopedBotDecision(registry, directory, "google-primary", "gemini-fixture");
  const first = await registry.agent(administrator, "google-primary", "conversation", directory);
  cleanups.push(() => first.agent.close());
  const session = await first.agent.create(directory);
  const input = {
    text: "antigravity.approval",
    attachments: [],
    model: "gemini-fixture",
    effort: "low",
    operationId: "one",
  };
  const events: HarnessAgentEvent[] = [];
  const complete = await first.agent.prompt(session, input, async (event) => {
    events.push(event);
    if (event.type === "permission") await first.agent.respondPermission(event.id, "yes");
  });
  expect(events.map((event) => event.type)).toEqual(["activity", "tool", "permission", "tool", "text"]);
  expect(events.at(-1)).toEqual({ type: "text", text: "Fixture approval received." });
  expect(complete).toEqual({
    stopReason: "complete",
    usage: {
      inputTokens: 20,
      outputTokens: 5,
      reasoningOutputTokens: 1,
      cachedInputTokens: 4,
      cacheWriteInputTokens: 0,
      totalTokens: 25,
    },
    context: {
      source: "provider",
      occupiedTokens: 8000,
      contextWindow: 1048576,
    },
  });
  await first.agent.close();

  const resumed = await registry.agent(administrator, "google-primary", "conversation", directory);
  cleanups.push(() => resumed.agent.close());
  const same = await resumed.agent.load(session.id, directory);
  expect(same.id).toBe(session.id);
  expect(same.info?.models[0]?.efforts.map((effort) => effort.id)).toEqual(["low", "high"]);
  await expect(
    resumed.agent.prompt(same, { ...input, text: "follow-up" }, async (event) => {
      expect(event).toEqual({ type: "text", text: "Antigravity reply (low)." });
    }),
  ).resolves.toMatchObject({ stopReason: "complete" });
  await expect(
    resumed.agent.prompt(same, { ...input, text: "antigravity.hold" }, async (event) => {
      if (event.type === "activity") await resumed.agent.cancel(same);
    }),
  ).resolves.toEqual({ stopReason: "cancelled" });
  await resumed.agent.close();

  const auto = await registry.agent(administrator, "google-primary", "conversation", directory, {
    permissionMode: "always-approve",
  });
  cleanups.push(() => auto.agent.close());
  await expect(auto.agent.load(session.id, directory)).rejects.toMatchObject({ code: "capabilityUnavailable" });
  const autoSession = await auto.agent.load(session.id, directory, { permissionMode: "always-approve" });
  expect(autoSession.id).toBe(session.id);
  const autoEvents: HarnessAgentEvent[] = [];
  await expect(
    auto.agent.prompt(autoSession, input, async (event) => {
      autoEvents.push(event);
      if (event.type === "permission") await auto.agent.respondPermission(event.id, null);
    }),
  ).resolves.toMatchObject({ stopReason: "complete" });
  expect(autoEvents).toEqual([{ type: "text", text: "Fixture native auto-approval active." }]);
});

const info: HarnessAgentInfo = {
  capabilities: {
    text: true,
    imageInput: true,
    fileInput: true,
    models: true,
    load: true,
    tools: true,
    permissions: true,
    imageGeneration: "unknown",
  },
  currentModel: "model",
  commands: [],
  models: [{ id: "model", name: "Model", efforts: [{ id: "high", name: "High" }] }],
};
async function eventually(predicate: () => Promise<boolean>) {
  for (let count = 0; count < 200; count++) {
    if (await predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw Error("conditionTimeout");
}
async function fixture(
  options: {
    fail?: boolean;
    hold?: boolean;
    steer?: (text: string) => Promise<void>;
    memory?: boolean;
    sharedCodex?: boolean;
    projectBinding?: (id: string) => Promise<ProjectSessionMembership | null>;
    beforeOpen?: () => Promise<void>;
    beforeDispatch?: (prompt: HarnessPrompt) => Promise<void>;
    reply?: (emit: (event: HarnessAgentEvent) => Promise<void>) => Promise<void>;
    modelReview?: ModelReviewPort;
    memoryClock?: () => number;
    sourcePage?: HarnessConversationOptions["sourcePage"];
    initialInfo?: HarnessAgentInfo;
    sessionInfo?: HarnessAgentInfo;
    openFailure?: HarnessError;
    attachmentInstructions?: HarnessConversationOptions["instructions"];
    workspace?: HarnessConversationOptions["workspace"];
    extraRuntimeId?: string;
  } = {},
) {
  const directory = await temporary(),
    metadata = new SQLiteHarnessMetadata(join(directory, "metadata.sqlite"));
  const prompts: Array<{ runtime: string; session: string; cwd: string; text: string; model: string | null }> = [];
  const openedModes: Array<HarnessPermissionMode | undefined> = [];
  const sharedConnections: boolean[] = [];
  let opened = 0,
    closed = 0;
  const open = async (cwd: string, id = randomUUID()) => {
    opened++;
    if (options.openFailure) throw options.openFailure;
    await options.beforeOpen?.();
    return { id, cwd, ...(options.sessionInfo ? { info: options.sessionInfo } : {}) };
  };
  let release: (() => void) | null = null;
  const registry = new HarnessRegistry(
    metadata,
    ["codex", "grok-build", ...(options.extraRuntimeId ? [options.extraRuntimeId] : [])].map((id) => ({
      id,
      name: id,
      kind: id === "codex" ? ("codex" as const) : ("grok-build" as const),
      deployment: "local" as const,
      factory: {
        create: async (_runtime, scope): Promise<HarnessAgent> => ({
          initialize: async () => options.initialInfo ?? info,
          create: async (cwd, config) => {
            openedModes.push(config?.permissionMode);
            return open(cwd);
          },
          load: async (id, cwd, config) => {
            openedModes.push(config?.permissionMode);
            return open(cwd, id);
          },
          prompt: async (session, input, emit) => {
            await options.beforeDispatch?.(input);
            await input.beforeDispatch?.();
            sharedConnections.push(scope.sharedCodex === true);
            prompts.push({ runtime: id, session: session.id, cwd: session.cwd, text: input.text, model: input.model });
            if (options.hold) await new Promise<void>((resolve) => (release = resolve));
            if (options.fail) throw Error("disconnect");
            if (options.reply) await options.reply(emit);
            else await emit({ type: "text", text: `${id} reply` });
            return { stopReason: "complete" };
          },
          ...(id === "codex" && options.steer
            ? {
                steering: {
                  ready: () => release !== null,
                  send: async (_session, input) => options.steer!(input.text),
                },
              }
            : {}),
          cancel: async () => release?.(),
          respondPermission: async () => {},
          close: async () => {
            closed++;
            release?.();
          },
        }),
      },
    })),
  );
  await registry.initialize();
  const history = new JsonlHarnessHistory(join(directory, "history"));
  const memory = createProjectMemory({
    metadata,
    history,
    authorize: async () => {},
    now: options.memoryClock,
    assignment: options.projectBinding,
    models: options.modelReview ?? memoryFixtureOrganizer,
  });
  const conversations = new HarnessConversations({
    metadata,
    history,
    memory: options.memory ? memory : undefined,
    sharedCodex: options.sharedCodex,
    registry,
    workspace: options.workspace ?? (async () => directory),
    authorize: async () => {},
    attachments: async () => [],
    instructions: options.attachmentInstructions,
    sourcePage: options.sourcePage,
  });
  const sessionMemory = memorySessionOperations(memory, metadata, (...args) => conversations.memoryAuthority(...args));
  cleanups.push(async () => {
    await conversations.close();
    await memory.close();
    await metadata.close();
  });
  return {
    directory,
    memory,
    metadata,
    registry,
    conversations,
    sessionMemory,
    prompts,
    openedModes,
    sharedConnections,
    settleMemory: () => runDueMemory(metadata, memory),
    lifecycle: () => ({ opened, closed }),
    release: () => release?.(),
  };
}
test("legacy summaries recover a matching run without writing back or crossing runtime boundaries", async () => {
  const f = await fixture();
  const { id } = (await f.conversations.create(administrator, { runtimeId: "grok-build" })).conversation;
  const key = "conversation:" + id;
  const stored = decode<StoredConversation>(await f.metadata.read(key))!;
  const runId = randomUUID();
  stored.lastRunId = runId;
  delete stored.selection;
  const run = {
    id: runId,
    owner: stored.owner,
    conversationId: id,
    runtimeId: stored.runtimeId,
    model: "fixture-model",
    effort: "high",
  };
  await f.metadata.transaction(async (tx) => {
    await save(tx, key, "conversation", stored.owner, stored);
    await save(tx, "run:" + runId, "run", stored.owner, run);
  });
  const before = await f.metadata.read(key);
  expect((await f.conversations.list(administrator))[0]?.selection).toEqual({ model: run.model, effort: run.effort });
  expect((await f.conversations.summary(administrator, id)).threadSettings).toMatchObject({
    runtimeContext: "harness:grok-build",
    model: run.model,
    effort: run.effort,
  });
  expect(await f.metadata.read(key)).toEqual(before);
  await f.metadata.transaction((tx) => save(tx, "run:" + runId, "run", stored.owner, { ...run, runtimeId: "codex" }));
  expect((await f.conversations.summary(administrator, id)).model).toBeUndefined();
});
for (const late of ["success", "failure"] as const)
  test(`late runtime ${late} cannot change the capability catalog of a newer configuration`, async () => {
    const opening = Promise.withResolvers<void>();
    const resumed = Promise.withResolvers<void>();
    let first = true;
    const { registry, directory } = await fixture({
      async beforeOpen() {
        if (!first) return;
        first = false;
        opening.resolve();
        await resumed.promise;
        if (late === "failure") throw new HarnessError("authentication", 403);
      },
    });
    const target = "grok-build";
    const original = await registry.agent(administrator, target, "old-session", directory);
    try {
      const outcome = original.agent.create(directory).then(
        () => "success",
        () => "failure",
      );
      await opening.promise;
      const configured = await registry.configure(administrator, { ...original.runtime, name: "Renamed Runtime" });
      expect(configured.runtimes.find(({ id }) => id === target)).toMatchObject({
        revision: original.runtime.revision + 1,
        status: "unknown",
        models: [],
      });
      resumed.resolve();
      expect(await outcome).toBe(late);
      const current = (await registry.catalog(administrator)).runtimes.find(({ id }) => id === target);
      expect(current).toMatchObject({ name: "Renamed Runtime", status: "unknown", models: [] });
      expect(current?.error).toBeUndefined();

      const confirmed = (await registry.probe(administrator, target, directory)).runtimes.find(
        ({ id }) => id === target,
      )!;
      expect(confirmed).toMatchObject({ status: "ready", models: info.models });
      const updated = await registry.configure(administrator, {
        ...confirmed,
        defaultModel: "model",
        defaultEffort: "high",
      });
      expect(updated.runtimes.find(({ id }) => id === target)).toMatchObject({
        status: "ready",
        models: info.models,
        defaultModel: "model",
        defaultEffort: "high",
      });
      await expect(registry.configure(administrator, { ...confirmed, defaultModel: "model" })).rejects.toMatchObject({
        code: "conflict",
        status: 409,
      });
    } finally {
      resumed.resolve();
      await original.agent.close();
    }
  });

test("private read-only recall uses disposable host sessions for an authorized administrator without contributing", async () => {
  const f = await fixture({ memory: true, sharedCodex: true });
  const projectId = "workspace";
  await f.memory.policies.configure(administrator.owner, projectId, { revision: 0, write: true, recall: true });
  const { conversation } = await f.conversations.create(administrator, {
    runtimeId: "codex",
    projectId,
    memoryPrivate: true,
  });
  for (const text of ["Project convention: secret-theme = jade", "Continue"]) {
    await f.conversations.submit(administrator, conversation.id, { requestId: randomUUID(), text });
    await eventually(
      async () => (await f.conversations.snapshot(administrator, conversation.id)).run?.status === "complete",
    );
  }
  expect(f.sharedConnections).toEqual([true, true]);
  expect(f.prompts[1]!.session).not.toBe(f.prompts[0]!.session);
  expect(f.prompts[1]!.text).toContain("secret-theme");
  expect(await f.memory.catalog(administrator.owner, projectId)).toEqual([]);
}, 30000);

test("an existing non-private project conversation resumes through shared Codex without changing its history", async () => {
  const projectId = "workspace";
  const f = await fixture({ memory: true, sharedCodex: true });
  const enabled = await f.memory.policies.configure(administrator.owner, projectId, {
    revision: 0,
    write: false,
    recall: true,
  });
  const { conversation } = await f.conversations.create(administrator, { runtimeId: "codex", projectId });
  const run = async (text: string, id = conversation.id) => {
    const sent = await f.conversations.submit(administrator, id, { requestId: randomUUID(), text });
    await eventually(async () => (await f.conversations.snapshot(administrator, id)).run?.status === "complete");
    return sent.runId;
  };
  const original = await run("Existing history");
  expect(f.sharedConnections).toEqual([true]);
  await f.memory.policies.configure(administrator.owner, projectId, {
    revision: enabled.revision,
    write: false,
    recall: false,
  });
  const resumed = await run("Resume this same conversation");
  expect(f.sharedConnections).toEqual([true, true]);
  expect(f.prompts[0]!.session).not.toBe(f.prompts[1]!.session);
  expect(f.prompts[1]!.cwd).toBe(f.directory);
  expect(f.prompts[1]!.text).toContain("Existing history");
  const snapshot = await f.conversations.snapshot(administrator, conversation.id);
  expect(snapshot.conversation.id).toBe(conversation.id);
  expect(snapshot.messages.filter(({ role }) => role === "user").map(({ runId }) => runId)).toEqual([
    original,
    resumed,
  ]);
  const native = await run("Reuse the shared binding");
  expect(f.prompts[2]!.session).toBe(f.prompts[1]!.session);
  expect(native).not.toBe(resumed);
  const privateSession = await f.conversations.create(administrator, {
    runtimeId: "codex",
    projectId,
    memoryPrivate: true,
  });
  await run("Stay private", privateSession.conversation.id);
  expect(f.sharedConnections).toEqual([true, true, true, false]);
}, 30000);

test("an advertised ACP steering implementation uses the shared interface and never starts a detached turn", async () => {
  const directory = await temporary();
  const command = join(import.meta.dir, "../support/antigravity-acp-fixture.mjs");
  await writeFile(join(directory, "signed-in"), "");
  await writeFile(join(directory, "enable-steering"), "");
  const agent = claudeAgent({
    command,
    cwd: directory,
    env: {
      HOME: directory,
      PATH: process.env.PATH,
      CLAUDE_CODE_EXECUTABLE: "fixture",
      CLAUDE_CONFIG_DIR: join(directory, ".claude"),
      CLAUDE_AGENT_ACP_PROTOCOL: "v1",
    },
  });
  cleanups.push(() => agent.close());
  const session = await agent.create(directory);
  const events: HarnessAgentEvent[] = [];
  expect(agent.steering.ready()).toBe(false);
  const run = agent.prompt(
    session,
    { text: "claude.hold", attachments: [], model: null, effort: null, operationId: "first" },
    async (event) => {
      events.push(event);
    },
  );
  void run.catch(() => {});
  await eventually(async () => events.some(({ type }) => type === "activity"));
  expect(agent.steering.ready()).toBe(true);
  await expect(
    agent.steering.send(session, { text: "Arrived after the safe point.", attachments: [] }),
  ).rejects.toMatchObject({ code: "busy", dispatched: false });
  await agent.steering.send(session, { text: "Use the second detail.", attachments: [] });
  expect((await run).stopReason).toBe("complete");
  expect(events).toContainEqual({ type: "text", text: "Fixture applied: Use the second detail." });
  expect(agent.steering.ready()).toBe(false);
}, 15000);

test("Antigravity keeps concurrent native prompt output in the original run after its first response", async () => {
  const directory = await temporary();
  await writeFile(join(directory, "signed-in"), "");
  await writeFile(join(directory, "enable-steering"), "");
  const agent = new AntigravityHarnessAgent({
    command: join(import.meta.dir, "../support/antigravity-acp-fixture.mjs"),
    cwd: directory,
    env: { HOME: directory, PATH: process.env.PATH },
  });
  cleanups.push(() => agent.close());
  const session = await agent.create(directory);
  expect(agent.steering.ready()).toBe(false);
  const events: HarnessAgentEvent[] = [];
  const run = agent.prompt(
    session,
    { text: "antigravity.hold", attachments: [], model: null, effort: null, operationId: "first" },
    async (event) => {
      events.push(event);
    },
  );
  void run.catch(() => {});
  await eventually(async () => events.some(({ type }) => type === "activity"));
  expect(agent.steering.ready()).toBe(true);
  const supplement = agent.steering.send(session, { text: "Supplement: use the second detail.", attachments: [] });
  await expect(supplement).resolves.toBeUndefined();
  expect((await run).stopReason).toBe("complete");
  expect(events.filter(({ type }) => type === "text")).toEqual([
    { type: "text", text: "Original response before the supplement settled." },
    { type: "text", text: "Fixture applied: Supplement: use the second detail." },
  ]);
  expect(agent.steering.ready()).toBe(false);
  await expect(agent.steering.send(session, { text: "Too late", attachments: [] })).rejects.toMatchObject({
    code: "busy",
    dispatched: false,
  });
}, 15000);

test("ZCode denies a pending application write when the native turn fails before acknowledgment", async () => {
  const cwd = await temporary();
  const provider = join(cwd, "provider.json");
  const receipt = join(cwd, "permission-result.txt");
  await writeFile(provider, JSON.stringify({ writePermissionProbe: true }));
  const agent = new ZCodeHarnessAgent({
    command: join(import.meta.dir, "../support/zcode-stdio-fixture.mjs"),
    cwd,
    env: { PATH: process.env.PATH, HOME: cwd, ZCODE_PERSONAL_PROVIDER_CONFIG_FILE: provider },
    model: "fixture",
    providerId: "fixture",
    application: {
      instructions: "Write the requested artifact.",
      scope: "creation",
      nativeOutput: true,
      mcpServer: { type: "http", name: "panda", url: "http://127.0.0.1:1", headers: [] },
    },
  });
  cleanups.push(() => agent.close());
  const session = await agent.create(cwd);
  const prompt = (text: string) =>
    agent.prompt(
      session,
      { text, attachments: [], model: null, effort: null, operationId: randomUUID() },
      async () => {},
    );
  await expect(prompt("Write the report")).resolves.toMatchObject({ stopReason: "complete" });
  expect(await readFile(receipt, "utf8")).toBe("allow");
  await expect(prompt("Fail before acknowledgment")).rejects.toMatchObject({ code: "deliveryUncertain" });
  expect(await readFile(receipt, "utf8")).toBe("deny");
}, 5000);

test("ZCode follows native guide delivery and keeps output from a late follow-up", async () => {
  const cwd = await temporary();
  const provider = join(cwd, "provider.json");
  await writeFile(provider, JSON.stringify({ steering: true }));
  const agent = new ZCodeHarnessAgent({
    command: join(import.meta.dir, "../support/zcode-stdio-fixture.mjs"),
    cwd,
    env: { PATH: process.env.PATH, HOME: cwd, ZCODE_PERSONAL_PROVIDER_CONFIG_FILE: provider },
    model: "fixture",
    providerId: "fixture",
  });
  cleanups.push(() => agent.close());
  const session = await agent.create(cwd);
  expect(agent.steering.ready()).toBe(false);

  for (const [supplement, result, totalTokens] of [
    ["While the turn is active", ["ZCode applied: While the turn is active"], 15],
    ["Queue this supplement", ["ZCode applied: Queue this supplement"], 15],
    ["After the boundary", ["Primary response.", "ZCode applied: After the boundary"], 30],
  ] as const) {
    const events: HarnessAgentEvent[] = [];
    const run = agent.prompt(
      session,
      { text: "zcode.hold", attachments: [], model: null, effort: null, operationId: randomUUID() },
      async (event) => {
        events.push(event);
      },
    );
    void run.catch(() => {});
    await eventually(async () => agent.steering.ready());
    await expect(agent.steering.send(session, { text: "Reject supplement", attachments: [] })).rejects.toMatchObject({
      code: "busy",
      dispatched: false,
    });
    await agent.steering.send(session, { text: supplement, attachments: [] });
    expect(await run).toMatchObject({ stopReason: "complete", usage: { totalTokens } });
    expect(events.flatMap((event) => (event.type === "text" ? [event.text] : []))).toEqual(result);
    expect(agent.steering.ready()).toBe(false);
  }

  const stopped = agent.prompt(
    session,
    { text: "zcode.hold", attachments: [], model: null, effort: null, operationId: randomUUID() },
    async () => {},
  );
  void stopped.catch(() => {});
  await eventually(async () => agent.steering.ready());
  await agent.steering.send(session, { text: "While the turn is active", attachments: [] });
  await agent.cancel(session);
  expect((await stopped).stopReason).toBe("cancelled");
}, 15000);

test("Codex steering is owned, fenced to the active turn and never replayed after an uncertain acknowledgement", async () => {
  const received: string[] = [];
  const f = await fixture({
    hold: true,
    steer: async (text) => {
      received.push(text);
      if (text === "Unconfirmed") throw new HarnessPromptError("deliveryUncertain", true, 409);
    },
  });
  const { conversation } = await f.conversations.create(administrator, { runtimeId: "codex" });
  const id = conversation.id;
  const turn = await f.conversations.submit(administrator, id, { requestId: randomUUID(), text: "Start" });
  await eventually(async () => (await f.conversations.snapshot(administrator, id)).canSteer === true);
  const supplement = { requestId: randomUUID(), expectedTurnId: turn.runId, clientId: "local:1", text: "Continue" };
  await expect(f.conversations.steer({ ...administrator, owner: "other" }, id, supplement)).rejects.toMatchObject({
    code: "notFound",
  });
  await expect(
    f.conversations.steer(administrator, id, { ...supplement, expectedTurnId: randomUUID() }),
  ).rejects.toMatchObject({ code: "busy" });
  expect(await f.conversations.steer(administrator, id, supplement)).toEqual({ runId: turn.runId, replay: false });
  expect(await f.conversations.steer(administrator, id, supplement)).toEqual({ runId: turn.runId, replay: true });
  const unconfirmed = { ...supplement, requestId: randomUUID(), text: "Unconfirmed" };
  await expect(f.conversations.steer(administrator, id, unconfirmed)).rejects.toMatchObject({
    code: "deliveryUncertain",
  });
  await expect(f.conversations.steer(administrator, id, unconfirmed)).rejects.toMatchObject({
    code: "deliveryUncertain",
  });
  expect(received).toEqual(["Continue", "Unconfirmed"]);
  f.release();
  await eventually(async () => (await f.conversations.snapshot(administrator, id)).run?.status === "complete");
  expect((await f.conversations.snapshot(administrator, id)).messages.filter((message) => message.steered)).toEqual([
    expect.objectContaining({ clientId: "local:1", runId: turn.runId, text: "Continue" }),
  ]);
}, 30000);

test("managed sends and steering derive attachment workspace needs from user text", async () => {
  const received: string[] = [];
  const f = await fixture({
    hold: true,
    attachmentInstructions: ({ cwd, id }) => attachmentInstructions(() => cwd, [cwd], id),
    steer: async (text) => {
      received.push(text);
    },
  });
  const guidance = sessionSkillContext([], "Export a PDF when the user requests one. 保存 PNG 图片。");
  const { conversation } = await f.conversations.create(administrator, { runtimeId: "codex" });
  const id = conversation.id;
  const text = "继续重构。";
  const { runId } = await f.conversations.submit(administrator, id, {
    requestId: randomUUID(),
    text: text + "\n" + guidance,
  });
  await eventually(async () => (await f.conversations.snapshot(administrator, id)).canSteer === true);

  const supplement = (text: string) =>
    f.conversations.steer(administrator, id, {
      requestId: randomUUID(),
      expectedTurnId: runId,
      text: text + "\n" + guidance,
    });
  await supplement("请继续检查代码。");
  expect(f.prompts.at(-1)?.text).toContain(text + "\n" + guidance);
  expect(f.prompts.at(-1)?.text).not.toContain("<panda_attachment_workspace>");
  expect(received[0]).toBe("请继续检查代码。\n" + guidance);
  await expect(stat(join(f.directory, "attachments"))).rejects.toMatchObject({ code: "ENOENT" });

  await supplement("请导出一份 CSV 文件。");
  expect(received[1]).toContain(JSON.stringify(join(f.directory, "attachments", "output", id)));
  expect(received[1]).toContain(guidance);
  f.release();
  await eventually(async () => (await f.conversations.snapshot(administrator, id)).run?.status === "complete");
}, 30000);

test("canceling a turn while attachment instructions are prepared prevents steering dispatch", async () => {
  const started = Promise.withResolvers<void>();
  const release = Promise.withResolvers<string>();
  const received: string[] = [];
  const f = await fixture({
    hold: true,
    attachmentInstructions: () => {
      started.resolve();
      return release.promise;
    },
    steer: async (text) => {
      received.push(text);
    },
  });
  const { conversation } = await f.conversations.create(administrator, { runtimeId: "codex" });
  const id = conversation.id;
  const turn = await f.conversations.submit(administrator, id, { requestId: randomUUID(), text: "Start" });
  await eventually(async () => (await f.conversations.snapshot(administrator, id)).canSteer === true);
  const pending = f.conversations.steer(administrator, id, {
    requestId: randomUUID(),
    expectedTurnId: turn.runId,
    text: "Please export a CSV",
  });
  void pending.catch(() => {});
  await started.promise;
  try {
    await f.conversations.cancel(administrator, id, turn.runId);
  } finally {
    release.resolve("attachment context");
  }
  await expect(pending).rejects.toMatchObject({ code: "busy" });
  expect(received).toEqual([]);
  await eventually(async () => (await f.conversations.snapshot(administrator, id)).run?.status === "cancelled");
}, 30000);
test("project memory learns a completed user's convention, scopes recall and refreshes revoked native bindings", async () => {
  const { conversations, sessionMemory, memory, prompts, metadata, settleMemory } = await fixture({ memory: true });
  const projectId = "atlas";
  const create = async (projectId: string, runtimeId: string, principal = administrator) =>
    (await conversations.create(principal, { projectId, runtimeId })).conversation.id;
  const source = await create(projectId, "codex");
  const release = await create(projectId, "grok-build");
  const sibling = await create("another-project", "grok-build");
  const neighbor = { owner: "neighbor", administrator: true };
  const privateConversation = await create(projectId, "grok-build", neighbor);
  const send = async (id: string, text: string, principal = administrator) => {
    const response = await conversations.submit(principal, id, { requestId: randomUUID(), text });
    await eventually(async () => (await conversations.snapshot(principal, id)).run?.status === "complete");
    await settleMemory();
    return response.runId;
  };

  await send(source, "Project convention [release]: cache ttl = ignored");
  expect(await memory.catalog(administrator.owner, projectId)).toEqual([]);
  await memory.policies.configure(administrator.owner, projectId, {
    revision: 0,
    write: true,
    recall: true,
    model: memoryFixturePolicy,
  });
  await memory.policies.configure(neighbor.owner, projectId, {
    revision: 0,
    write: true,
    recall: true,
    model: memoryFixturePolicy,
  });
  await memory.policies.configure(administrator.owner, "another-project", {
    revision: 0,
    write: true,
    recall: true,
    model: memoryFixturePolicy,
  });
  await send(source, "Project convention [release]: cache ttl = 24 hours");
  await eventually(async () => (await memory.catalog(administrator.owner, projectId)).length === 1);
  await send(sibling, "What is the release cache ttl?");
  expect(prompts.at(-1)!.text).not.toContain("24 hours");
  await send(privateConversation, "What is the release cache ttl?", neighbor);
  expect(prompts.at(-1)!.text).not.toContain("24 hours");
  await send(release, "What is the normal cache ttl?");
  expect(prompts.at(-1)!.text).not.toContain("24 hours");
  const memoryId = (await memory.catalog(administrator.owner, projectId))[0]!.id;
  const runId = await send(release, "What is the release cache ttl?");
  const previous = prompts.at(-1)!;
  expect(previous.text).toContain("24 hours");
  expect(previous.text).toContain(source);
  expect(previous.runtime).toBe("grok-build");
  expect((await sessionMemory.details(administrator, release)).recalls).toMatchObject([{ runId, status: "sent" }]);
  await send(release, "Remind me of the release cache ttl");
  expect(prompts.at(-1)!.session).toBe(previous.session);
  expect(prompts.at(-1)!.text).not.toContain("24 hours");

  await conversations.delete(administrator, source);
  const retained = (await memory.catalog(administrator.owner, projectId))[0]!;
  expect(retained.value).toBe("24 hours");
  await expect(conversations.snapshot(administrator, source)).rejects.toMatchObject({ code: "notFound" });
  await expect(
    memory.sourceHistory.sourceLocation(administrator.owner, projectId, source, retained.sources[0]!.messageId),
  ).resolves.toMatchObject({ retained: true });
  const impact = await sessionMemory.removalImpact(administrator, source);
  await sessionMemory.configure(administrator, source, { revision: 0, revoke: true, impactToken: impact.token });
  await expect(memory.sourceHistory.detail(administrator.owner, projectId, memoryId)).rejects.toMatchObject({
    code: "notFound",
  });
  expect(await memory.catalog(administrator.owner, projectId)).toEqual([]);
  expect((await sessionMemory.details(administrator, release)).recalls).toMatchObject([{ references: [] }]);
  await send(release, "Remind me of the release cache ttl");
  expect(prompts.at(-1)!.session).not.toBe(previous.session);
  expect(prompts.at(-1)!.text).not.toContain("24 hours");
  expect(await metadata.list("project-memory-job")).toEqual([]);
}, 20000);

test("withdrawal after dispatch staging prevents native delivery of recalled evidence", async () => {
  const owner = administrator.owner;
  const projectId = "atlas";
  let staged: HarnessPrompt | undefined;
  const resume = Promise.withResolvers<void>();
  let pause = false;
  const f = await fixture({
    memory: true,
    beforeDispatch: async (prompt) => {
      if (!pause) return;
      staged = prompt;
      await resume.promise;
    },
  });
  const create = async () => (await f.conversations.create(administrator, { projectId })).conversation.id;
  const source = await create();
  const target = await create();
  await f.memory.policies.configure(owner, projectId, {
    revision: 0,
    write: true,
    recall: true,
    model: memoryFixturePolicy,
  });
  await f.conversations.submit(administrator, source, {
    requestId: randomUUID(),
    text: "Project convention [release]: cache ttl = 24 hours",
  });
  await eventually(async () => (await f.conversations.snapshot(administrator, source)).run?.status === "complete");
  await f.settleMemory();
  await eventually(async () => (await f.memory.catalog(owner, projectId)).length === 1);
  pause = true;
  try {
    const { runId } = await f.conversations.submit(administrator, target, {
      requestId: randomUUID(),
      text: "What is the release cache ttl?",
    });
    await eventually(async () => staged !== undefined);
    const input = staged!;
    expect(input.text).toContain("24 hours");
    expect(JSON.parse(await input.memoryLookup!("release cache ttl")).evidence[0].value).toBe("24 hours");
    expect(typeof input.beforeDispatch).toBe("function");
    expect((await f.conversations.snapshot(administrator, target)).run?.status).toBe("dispatching");
    expect((await f.sessionMemory.details(administrator, target)).recalls).toMatchObject([
      { runId, status: "possible" },
    ]);
    const impact = await f.sessionMemory.removalImpact(administrator, source);
    await f.sessionMemory.configure(administrator, source, { revision: 0, revoke: true, impactToken: impact.token });
    await expect(input.memoryLookup!("release cache ttl")).rejects.toMatchObject({ code: "conflict" });
  } finally {
    pause = false;
    resume.resolve();
  }
  await eventually(async () => (await f.conversations.snapshot(administrator, target)).run?.status === "error");
  expect((await f.conversations.snapshot(administrator, target)).run?.error).toBe("conflict");
  expect(f.prompts).toHaveLength(1);
  expect((await f.sessionMemory.details(administrator, target)).recalls.some(({ status }) => status === "sent")).toBe(
    false,
  );
}, 20000);

test("cancel while the native session is opening prevents a staged dispatch", async () => {
  const opening = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  const f = await fixture({
    beforeOpen: async () => {
      opening.resolve();
      await resume.promise;
    },
  });
  const id = (await f.conversations.create(administrator, {})).conversation.id;
  const { runId } = await f.conversations.submit(administrator, id, { requestId: randomUUID(), text: "Cancel this" });
  try {
    await opening.promise;
    expect((await f.conversations.snapshot(administrator, id)).run?.status).toBe("prepared");
    await f.conversations.cancel(administrator, id, runId);
  } finally {
    resume.resolve();
  }
  await eventually(async () => (await f.conversations.snapshot(administrator, id)).run?.status === "cancelled");
  expect(f.prompts).toEqual([]);
  await eventually(async () => f.lifecycle().closed === 1);
  expect(f.lifecycle()).toEqual({ opened: 1, closed: 1 });
});

test("streamed text flushes by elapsed time and UTF-8 bytes before a later tool event", async () => {
  const started = Promise.withResolvers<(event: HarnessAgentEvent) => Promise<void>>();
  const complete = Promise.withResolvers<void>();
  const f = await fixture({
    reply: async (emit) => {
      started.resolve(emit);
      await complete.promise;
    },
  });
  const id = (await f.conversations.create(administrator, {})).conversation.id;
  const snapshot = () => f.conversations.snapshot(administrator, id);
  const assistant = async () => (await snapshot()).messages.find((message) => message.role === "assistant");
  await f.conversations.submit(administrator, id, { requestId: randomUUID(), text: "Verify stream ordering" });
  try {
    const emit = await started.promise;
    const short = "Start ";
    const large = "测".repeat(5462);
    await emit({ type: "text", text: short });
    await eventually(async () => (await assistant())?.text === short);
    await emit({ type: "text", text: large });
    expect((await assistant())?.text).toBe(short + large);
    await emit({ type: "activity" });
    await emit({ type: "text", text: " tail" });
    await emit({ type: "tool", id: "fixture-tool", name: "Fixture tool", status: "running" });
    const tail = await snapshot();
    expect(tail.messages.find((message) => message.role === "assistant")?.text).toBe(short + large + " tail");
    expect(tail.messages.filter((message) => message.role === "tool")).toMatchObject([
      { text: "Fixture tool", role: "tool", status: "running" },
    ]);
  } finally {
    complete.resolve();
  }
  await eventually(async () => (await snapshot()).run?.status === "complete");
});

test("Qwen ACP thought chunks stream into expandable reasoning activity, not final answers or handoffs", async () => {
  const { AcpTurnEvents } = await import("../../src/server/harness/adapters/acp.js");
  const { harnessPresentation } = await import("../../src/shared/harness/presentation.js");
  const { projectHarnessHistory } = await import("../../src/server/harness/conversation-read.js");
  const { handoffContext } = await import("../../src/server/harness/context.js");
  const started = Promise.withResolvers<(event: HarnessAgentEvent) => Promise<void>>();
  const complete = Promise.withResolvers<void>();
  const events = new AcpTurnEvents(true);
  const f = await fixture({
    reply: async (emit) => {
      started.resolve(emit);
      await complete.promise;
      await events.finishThoughts("complete");
    },
  });
  const id = (await f.conversations.create(administrator, {})).conversation.id;
  const snapshot = () => f.conversations.snapshot(administrator, id);
  await f.conversations.submit(administrator, id, { requestId: randomUUID(), text: "Show progress" });
  try {
    const emit = await started.promise;
    const thought = (text: string) =>
      events.update(
        {
          sessionUpdate: "agent_thought_chunk",
          content: { type: "text", text },
        },
        emit,
      );
    await thought("分析 ");
    await thought("测试");
    await eventually(async () =>
      (await snapshot()).messages.some(
        (message) => message.activity?.kind === "reasoning" && message.text === "分析 测试",
      ),
    );
    const live = await snapshot();
    expect(live.messages.find((message) => message.role === "assistant")?.text).toBe("");
    expect(harnessPresentation(live).turns[0]!.items).toContainEqual(
      expect.objectContaining({ type: "reasoning", status: "inProgress", summary: "分析 测试" }),
    );
    await events.update(
      { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Final answer" } },
      emit,
    );
    await eventually(async () =>
      (await snapshot()).messages.some(
        (message) => message.activity?.kind === "reasoning" && message.status === "complete",
      ),
    );
    // A second thought segment must be a new progress item; the end of the turn settles it too.
    await thought("Second step");
  } finally {
    complete.resolve();
  }
  await eventually(async () => (await snapshot()).run?.status === "complete");
  const settled = await snapshot();
  const settledTurn = harnessPresentation(settled).turns[0]!;
  const reasoning = settledTurn.items.filter(
    (item) => item.type === "reasoning" && item.id !== settledTurn.id + ":thinking",
  );
  expect(reasoning.map((item) => ({ summary: item.summary, status: item.status }))).toEqual([
    { summary: "分析 测试", status: "completed" },
    { summary: "Second step", status: "completed" },
  ]);
  expect(settled.messages.find((message) => message.role === "assistant")?.text).toBe("Final answer");
  const clipped = [
    {
      type: "text" as const,
      seq: 99,
      messageId: "reasoning-delta",
      text: "Provider display thought",
      activity: { kind: "reasoning" as const },
    },
  ];
  expect(projectHarnessHistory(clipped, true)[0]).toMatchObject({ role: "tool", activity: { kind: "reasoning" } });
  expect(handoffContext(clipped, { afterSeq: 0, exclude: [], earlierHistoryOmitted: true }).messages).toEqual([]);
  const hidden: HarnessAgentEvent[] = [];
  await new AcpTurnEvents(false).update(
    { sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "Other provider thought" } },
    async (event) => {
      hidden.push(event);
    },
  );
  expect(hidden).toEqual([{ type: "activity" }]);
});

test("project archives preview changes, migrate across stores, recall with opt-in and withdraw package evidence", async () => {
  const origin = await fixture({ memory: true });
  const target = await fixture({ memory: true });
  const owner = administrator.owner;
  const authorize = async () => {};
  const learn = async (f: typeof origin, projectId: string, value: string) => {
    const id = (await f.conversations.create(administrator, { projectId })).conversation.id;
    await f.conversations.submit(administrator, id, {
      requestId: randomUUID(),
      text: `Project convention: release cycle = ${value}`,
    });
    await eventually(async () => !(await f.conversations.snapshot(administrator, id)).conversation.activeRunId);
    await f.settleMemory();
    await eventually(async () => (await f.memory.catalog(owner, projectId)).some((entry) => entry.value === value));
    return id;
  };
  await origin.memory.policies.configure(owner, "origin", {
    revision: 0,
    write: true,
    recall: false,
    model: memoryFixturePolicy,
  });
  const source = await learn(origin, "origin", "7 days");
  const archive = await origin.memory.archives.exportArchive(owner, "origin");
  expect(archive.records).toEqual([{ key: "release-cycle", scope: "project", values: ["7 days"] }]);
  expect(JSON.stringify(archive)).not.toContain(source);
  expect(JSON.stringify(archive)).not.toContain("Project convention");
  const preview = async (project: string) => {
    const result = await target.memory.archives.archiveImport(owner, project, archive, undefined, authorize);
    if (!("token" in result)) throw Error("Missing archive preview");
    return result;
  };
  const commit = (project: string, token: string) =>
    target.memory.archives.archiveImport(owner, project, archive, token, authorize);

  const initial = await preview("target");
  expect(initial.added).toBe(1);
  await expect(
    target.memory.archives.archiveImport(owner, "target", archive, initial.token, async (_owner, _project, access) => {
      if (access === "contribute") throw new HarnessError("forbidden", 403);
    }),
  ).rejects.toMatchObject({ status: 403 });

  expect(await target.memory.catalog(owner, "target")).toEqual([]);
  await target.memory.policies.configure(owner, "target", {
    revision: 0,
    write: true,
    recall: false,
    model: memoryFixturePolicy,
  });
  await learn(target, "target", "14 days");
  await expect(commit("target", initial.token)).rejects.toMatchObject({ status: 409 });
  const conflict = await preview("target");
  expect(conflict.conflict).toBe(1);
  const receipt = await commit("target", conflict.token);
  expect(await commit("target", conflict.token)).toEqual(receipt);
  expect(await target.memory.catalog(owner, "target")).toMatchObject([
    { key: "release-cycle", state: "conflict", packages: [archive.packageId] },
  ]);
  expect(await target.memory.archives.archiveImports(owner, "target")).toHaveLength(1);
  await target.memory.archives.withdrawArchive(owner, "target", archive.packageId);
  expect(await target.memory.catalog(owner, "target")).toMatchObject([{ state: "active", value: "14 days" }]);
  expect((await preview("target")).withdrawn).toBe(true);
  await expect(commit("target", conflict.token)).rejects.toMatchObject({ status: 409 });

  const copy = await preview("copy");
  await commit("copy", copy.token);
  const conversation = (await target.conversations.create(administrator, { projectId: "copy" })).conversation.id;
  const ask = async () => {
    await target.conversations.submit(administrator, conversation, {
      requestId: randomUUID(),
      text: "What is the release cycle?",
    });
    await eventually(
      async () => !(await target.conversations.snapshot(administrator, conversation)).conversation.activeRunId,
    );
    return target.prompts.at(-1)!;
  };
  expect((await ask()).text).not.toContain("7 days");
  await target.memory.policies.configure(owner, "copy", { revision: 0, write: false, recall: true });
  const recalled = await ask();
  expect(recalled.text).toContain("7 days");
  expect(recalled.text).toContain(archive.packageId);
  expect((await target.sessionMemory.details(administrator, conversation)).recalls[0]).toMatchObject({
    status: "sent",
    references: [{ packages: [archive.packageId] }],
  });
  expect(await target.memory.catalog("another-owner", "copy")).toEqual([]);
  await target.memory.archives.withdrawArchive(owner, "copy", archive.packageId);
  const withdrawn = await ask();
  expect(withdrawn.text).not.toContain("7 days");
  expect(withdrawn.session).not.toBe(recalled.session);

  await origin.conversations.delete(administrator, source);
  expect((await origin.memory.archives.exportArchive(owner, "origin")).records.length).toBeGreaterThan(0);
  await origin.sessionMemory.configure(administrator, source, { revision: 0, revoke: true });
  expect((await origin.memory.archives.exportArchive(owner, "origin")).records).toEqual([]);
  await expect(
    origin.memory.archives.archiveImport(owner, "stale", archive, undefined, authorize),
  ).rejects.toMatchObject({
    status: 409,
  });
  await expect(
    target.memory.archives.archiveImport(owner, "forgery", { ...archive, records: [] }, undefined, authorize),
  ).rejects.toMatchObject({ status: 400 });
}, 30_000);

test("only the catalog's project binding permits memory, and a first link does not process earlier turns", async () => {
  const binding = new Map<string, ProjectSessionMembership>();
  const { conversations, sessionMemory, memory, prompts, settleMemory } = await fixture({
    memory: true,
    projectBinding: async (id) => binding.get(id) ?? null,
  });
  const projectId = "atlas";
  const owner = administrator.owner;
  const source = (await conversations.create(administrator, { projectId })).conversation.id;
  const target = (await conversations.create(administrator, { projectId })).conversation.id;
  binding.set(source, { projectId, checkpoint: null });
  await memory.policies.configure(owner, projectId, {
    revision: 0,
    write: true,
    recall: true,
    model: memoryFixturePolicy,
  });
  const send = async (id: string, text: string) => {
    await conversations.submit(administrator, id, { requestId: randomUUID(), text });
    await eventually(async () => (await conversations.snapshot(administrator, id)).run?.status === "complete");
    await settleMemory();
  };
  await send(source, "Project convention [release]: cache ttl = 24 hours");
  await eventually(async () => (await memory.catalog(owner, projectId)).length === 1);
  await send(target, "What is the release cache ttl?");
  expect(prompts.at(-1)!.text).toContain("What is the release cache ttl?");
  expect(prompts.at(-1)!.text).not.toContain("24 hours");
  await send(target, "Project convention [release]: pre-link token = excluded");
  await expect(sessionMemory.details(administrator, target)).rejects.toMatchObject({ code: "notFound" });

  binding.set(target, { projectId, checkpoint: null });
  expect((await sessionMemory.details(administrator, target)).contributions.entries).toEqual([]);
  await send(target, "What is the release cache ttl?");
  expect(prompts.at(-1)!.text).toContain("24 hours");
  await send(target, "Project convention [release]: cleanup interval = 3 days");
  await eventually(async () => (await memory.catalog(owner, projectId)).length === 2);
  expect((await memory.catalog(owner, projectId)).map(({ key }) => key).sort()).toEqual([
    "cache-ttl",
    "cleanup-interval",
  ]);
}, 20000);

test("the first durable project checkpoint excludes an in-flight independent turn and rejects a pre-link outbox record", async () => {
  const root = await temporary();
  const path = join(root, "projects.sqlite");
  const catalog = new ProjectCatalog(path);
  const project = catalog.save({ name: "Atlas", code: "atlas" }, 0).projects[0]!;
  const owner = administrator.owner;
  const start = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  let pause = false;
  try {
    const { conversations, sessionMemory, memory, metadata, prompts, settleMemory } = await fixture({
      memory: true,
      projectBinding: async (id) => catalog.sessionMembership(harnessConversationId(id)),
      beforeOpen: async () => {
        if (!pause) return;
        start.resolve();
        await resume.promise;
      },
    });
    const bind = (id: string) =>
      conversations.withAssignmentCheckpoints(administrator, [id], async ([session]) =>
        catalog.bindSession(project.id, session!),
      );
    const complete = async (id: string) => {
      await eventually(async () => (await conversations.snapshot(administrator, id)).run?.status === "complete");
      await settleMemory();
    };
    const send = (id: string, text: string) =>
      conversations.submit(administrator, id, { text, requestId: randomUUID() });
    const source = (await conversations.create(administrator, {})).conversation.id;
    const target = (await conversations.create(administrator, {})).conversation.id;
    await memory.policies.configure(owner, project.id, {
      revision: 0,
      write: true,
      recall: true,
      model: memoryFixturePolicy,
    });
    await bind(source);
    await send(source, "Project convention [release]: cache ttl = 24 hours");
    await complete(source);
    await eventually(async () => (await memory.catalog(owner, project.id)).length === 1);

    pause = true;
    const question = "What is the release cache ttl?";
    await send(target, question);
    await start.promise;
    const before = decode<MemoryConversation>(await metadata.read(conversationKey(target)))!;
    await bind(target);
    const first = {
      projectId: project.id,
      checkpoint: { throughSeq: before.lastSeq, throughBytes: before.historyBytes },
    };
    expect(catalog.sessionMembership(harnessConversationId(target))).toEqual(first);
    expect(
      catalog.snapshot().assignments.find((session) => session.id === harnessConversationId(target)),
    ).not.toHaveProperty("checkpoint");
    pause = false;
    resume.resolve();
    await complete(target);
    expect(prompts.at(-1)!.text).toContain(question);
    expect(prompts.at(-1)!.text).not.toContain("24 hours");
    expect((await sessionMemory.details(administrator, target)).recalls).toEqual([]);

    await send(target, question);
    await complete(target);
    expect(prompts.at(-1)!.text).toContain("24 hours");

    const old = (await conversations.create(administrator, {})).conversation.id;
    const statement = "Project convention [release]: private label = excluded";
    await send(old, statement);
    await complete(old);
    const committed = decode<MemoryConversation>(await metadata.read(conversationKey(old)))!;
    const oldMessage = (await conversations.snapshot(administrator, old)).messages.find(
      (message) => message.text === statement,
    )!;
    await bind(old);
    await metadata.transaction((tx) => stageCompletedMemory(tx, memory, committed, oldMessage));
    await settleMemory();
    expect((await memory.catalog(owner, project.id)).map(({ key }) => key)).toEqual(["cache-ttl"]);

    await send(target, "Project convention [release]: deployment lock = 3 minutes");
    await complete(target);
    await eventually(async () => (await memory.catalog(owner, project.id)).length === 2);
    await bind(target);
    const restarted = new ProjectCatalog(path);
    try {
      expect(restarted.sessionMembership(harnessConversationId(target))).toEqual(first);
    } finally {
      restarted.close();
    }
  } finally {
    resume.resolve();
    catalog.close();
  }
}, 20000);

test("project memory isolates conflicting values and respects inherited source controls", async () => {
  const { conversations, sessionMemory, memory, prompts, settleMemory } = await fixture({ memory: true });
  const projectId = "atlas";
  const first = (await conversations.create(administrator, { projectId })).conversation.id;
  const second = (await conversations.create(administrator, { projectId })).conversation.id;
  const target = (await conversations.create(administrator, { projectId })).conversation.id;
  await memory.policies.configure(administrator.owner, projectId, {
    revision: 0,
    write: true,
    recall: true,
    model: memoryFixturePolicy,
  });
  const send = async (id: string, text: string) => {
    await conversations.submit(administrator, id, { requestId: randomUUID(), text });
    await eventually(async () => (await conversations.snapshot(administrator, id)).run?.status === "complete");
    await settleMemory();
  };
  const entries = () => memory.catalog(administrator.owner, projectId);
  await send(first, "项目约定 [release]：cache ttl = 24h");
  await send(second, "Project convention [release]: cache ttl = 7d");
  await eventually(async () => (await entries())[0]?.state === "conflict");
  const id = (await entries())[0]!.id;
  const detail = () => memory.sourceHistory.detail(administrator.owner, projectId, id);
  await expect(detail()).rejects.toMatchObject({ code: "notFound" });
  expect(await memory.find(administrator.owner, projectId, "")).toEqual([]);
  await expect(memory.sourceHistory.detail("someone-else", projectId, id)).rejects.toMatchObject({ code: "notFound" });
  await expect(memory.sourceHistory.detail(administrator.owner, "other-project", id)).rejects.toMatchObject({
    code: "notFound",
  });
  await send(target, "release cache ttl?");
  expect(prompts.at(-1)!.text).not.toContain("Project memory");
  const earlier = await sessionMemory.removalImpact(administrator, second);
  expect(earlier).toMatchObject({ recovers: 1, stops: 0, retains: 0, pauses: 0 });
  await conversations.rename(administrator, second, "Source for the conflict");
  await expect(
    sessionMemory.configure(administrator, second, {
      revision: 0,
      revoke: true,
      write: false,
      recall: null,
      impactToken: earlier.token,
    }),
  ).rejects.toMatchObject({ code: "conflict" });
  const fresh = await sessionMemory.removalImpact(administrator, second);
  await sessionMemory.configure(administrator, second, {
    revision: 0,
    revoke: true,
    write: false,
    recall: null,
    impactToken: fresh.token,
  });
  expect((await entries())[0]).toMatchObject({ value: "24h", state: "active" });
  const recovered = await detail();
  expect(recovered.versions.map((event) => event.reason)).toEqual(["recovered", "recorded"]);
  expect(JSON.stringify(recovered)).not.toContain(second);
  expect(recovered.versions.map((event) => event.entry?.value)).not.toContain("7d");
  await sessionMemory.configure(administrator, target, {
    revision: 0,
    revoke: false,
    write: null,
    recall: false,
  });
  await send(target, "release cache ttl?");
  expect(prompts.at(-1)!.text).not.toContain("Project memory");
  await sessionMemory.configure(administrator, target, { revision: 1, revoke: false, write: null, recall: null });
  await send(target, "release cache ttl?");
  expect(prompts.at(-1)!.text).toContain("24h");
  const update = (await conversations.create(administrator, { projectId })).conversation.id;
  await send(update, "Replace project convention [release]: cache ttl = 48h");
  await eventually(async () => (await entries())[0]?.value === "48h");
  expect((await detail()).versions[0]).toMatchObject({ reason: "replaced", entry: { value: "48h" } });
  const removal = await sessionMemory.removalImpact(administrator, update);
  expect(removal.stops).toBe(1);
  await conversations.delete(administrator, update, removal.token);
  expect((await entries())[0]?.value).toBe("48h");
  const retainedImpact = await sessionMemory.removalImpact(administrator, update);
  await sessionMemory.configure(administrator, update, {
    revision: 0,
    revoke: true,
    impactToken: retainedImpact.token,
  });
  expect(await entries()).toEqual([]);
  const withdrawn = await detail();
  expect(withdrawn.current).toBeNull();
  expect(withdrawn.versions[0]).toMatchObject({ reason: "withdrawn", entry: null });
  expect(JSON.stringify(withdrawn)).not.toContain("48h");
  expect(JSON.stringify(withdrawn)).not.toContain(update);
  await send(target, "release cache ttl?");
  expect(prompts.at(-1)!.text).not.toContain("24h");
}, 20000);

test("project memory resumes failed jobs with an expiring claim and bounded retry", async () => {
  const f = await fixture();
  let now = Date.now();
  let available = false;
  let reads = 0;
  const history = new JsonlHarnessHistory(join(f.directory, "history"));
  const memory = createProjectMemory({
    metadata: f.metadata,
    history,
    authorize: async () => {
      reads++;
      if (!available) throw Error("test transient failure");
    },
    pathAllowed: () => true,
    now: () => now,
    models: memoryFixtureOrganizer,
  });
  const project = "retry-project";
  const opened = await f.conversations.create(administrator, { projectId: project });
  const id = opened.conversation.id;
  await memory.policies.configure(administrator.owner, project, {
    revision: 0,
    write: true,
    recall: true,
    model: memoryFixturePolicy,
  });
  const messageId = randomUUID(),
    runtimeId = "codex",
    runId = randomUUID();
  const text = "Project convention: test command = bun test";
  await f.metadata.transaction(async (tx) => {
    const row = await tx.get(conversationKey(id));
    const stored = decode<MemoryConversation>(row)!;
    const throughBytes = await history.append(stored.owner, id, stored.historyBytes, [
      {
        type: "message",
        seq: 1,
        message: {
          id: messageId,
          seq: 1,
          runId,
          runtimeId,
          model: null,
          attachments: [],
          text,
          status: "complete",
          createdAt: now,
          role: "user",
        },
      },
    ]);
    const next = { ...stored, lastSeq: 2, historyBytes: throughBytes };
    await save(tx, conversationKey(id), "conversation", stored.owner, next);
    await stageCompletedMemory(tx, memory, next, { id: messageId, runId, seq: 1 });
  });
  now += 5 * 60_000;
  await memory.organization.processPending();
  await memory.organization.processPending();
  expect(reads).toBe(1);
  const delayed = (await f.metadata.list("project-memory-organization"))[0]!;
  expect(delayed.updatedAt).toBeGreaterThan(now);
  const due = () => f.metadata.list("project-memory-organization", undefined, { limit: 1, updatedThrough: now });
  expect(await due()).toEqual([]);
  for (let iteration = 0; iteration < 3; iteration++) {
    now += 90_000;
    await memory.organization.processPending();
  }
  const source = decode<MemoryConversation>(await f.metadata.read(conversationKey(id)))!;
  expect(await memory.organization.contributions(source)).toMatchObject({ entries: [], pending: 0, failed: 1 });
  available = true;
  expect(await memory.organization.retryFailed(source)).toEqual({ retried: 1 });
  expect(await memory.organization.retryFailed(source)).toEqual({ retried: 0 });
  const queued = (await due())[0]!;
  await f.metadata.transaction((tx) =>
    tx.put({ ...queued, updatedAt: now + 30_000, revision: queued.revision + 1 }, queued.revision),
  );
  // A restarted worker waits for the abandoned claim to expire.
  const restarted = createProjectMemory({
    metadata: f.metadata,
    history,
    authorize: async () => {
      reads++;
    },
    pathAllowed: () => true,
    now: () => now,
    models: memoryFixtureOrganizer,
  });
  await restarted.organization.processPending();
  expect((await restarted.organization.contributions(source)).pending).toBe(1);
  now += 31_000;
  await restarted.organization.processPending();
  expect(await memory.organization.contributions(source)).toMatchObject({
    pending: 0,
    failed: 0,
    entries: [{ value: "bun test" }],
  });
}, 20000);

test("conversation deletion is owned, idempotent and durable, and fences every history or send entry", async () => {
  const f = await fixture();
  const created = await f.conversations.create(administrator, { runtimeId: "grok-build" }),
    id = created.conversation.id;
  await expect(f.conversations.delete({ owner: "other", administrator: true }, id)).rejects.toMatchObject({
    code: "notFound",
  });
  await writeFile(join(f.directory, "project-sentinel.txt"), "unchanged");
  await f.conversations.delete(administrator, id);
  await f.conversations.delete(administrator, id);
  expect(await readFile(join(f.directory, "project-sentinel.txt"), "utf8")).toBe("unchanged");
  expect((await f.conversations.list(administrator)).map((row) => row.id)).not.toContain(id);
  await expect(f.conversations.snapshot(administrator, id)).rejects.toMatchObject({ code: "notFound" });
  await expect(
    f.conversations.submit(administrator, id, { requestId: randomUUID(), text: "Do not resurrect" }),
  ).rejects.toMatchObject({ code: "notFound" });
  await expect(f.conversations.rename(administrator, id, "Resurrect")).rejects.toMatchObject({ code: "notFound" });
  const stored = await f.metadata.read("conversation:" + id);
  expect(JSON.parse(stored!.data).archivedAt).toBeGreaterThan(0);
  expect(f.prompts).toHaveLength(0);
});
test("deleting an active Harness conversation is rejected without cancelling its execution", async () => {
  const f = await fixture({ hold: true });
  const created = await f.conversations.create(administrator, { runtimeId: "grok-build" }),
    id = created.conversation.id;
  const run = await f.conversations.submit(administrator, id, { requestId: randomUUID(), text: "hello" });
  await eventually(async () => f.prompts.length === 1);
  await expect(f.conversations.delete(administrator, id)).rejects.toMatchObject({ code: "busy" });
  expect((await f.conversations.snapshot(administrator, id)).conversation.activeRunId).toBe(run.runId);
  f.release();
  await eventually(async () => (await f.conversations.snapshot(administrator, id)).run?.status === "complete");
  await f.conversations.delete(administrator, id);
  await expect(f.conversations.snapshot(administrator, id)).rejects.toMatchObject({ code: "notFound" });
});
test("an uncertain stopped conversation can be deleted without replaying the native prompt", async () => {
  const f = await fixture({ fail: true });
  const { conversation } = await f.conversations.create(administrator, { runtimeId: "grok-build" });
  await f.conversations.submit(administrator, conversation.id, {
    requestId: randomUUID(),
    text: "Do not retry automatically",
  });
  await eventually(
    async () => (await f.conversations.snapshot(administrator, conversation.id)).run?.status === "uncertain",
  );
  await f.conversations.delete(administrator, conversation.id);
  await expect(f.conversations.resolveUncertain(administrator, conversation.id)).rejects.toMatchObject({
    code: "notFound",
  });
  expect(f.prompts).toHaveLength(1);
});
describe("Harness runtime ownership, transactions and portable context", () => {
  test("permission changes are owned, revision fenced, frozen while active and reset across runtimes", async () => {
    const f = await fixture({
      hold: true,
      initialInfo: { ...info, capabilities: { ...info.capabilities, permissionModes: ["ask", "always-approve"] } },
    });
    await f.registry.probe(administrator, "grok-build", f.directory);
    const created = await f.conversations.create(administrator, { runtimeId: "grok-build" });
    const id = created.conversation.id;
    await expect(
      f.conversations.configurePermission(
        { owner: "other", administrator: true },
        id,
        "always-approve",
        created.conversation.revision,
      ),
    ).rejects.toMatchObject({ code: "notFound" });
    await expect(
      f.conversations.configurePermission(administrator, id, "full-access", created.conversation.revision),
    ).rejects.toMatchObject({ code: "capabilityUnavailable" });
    await expect(
      f.conversations.configurePermission(administrator, id, "unknown", created.conversation.revision),
    ).rejects.toMatchObject({ code: "invalidInput" });
    const configured = await f.conversations.configurePermission(
      administrator,
      id,
      "always-approve",
      created.conversation.revision,
    );
    await expect(
      f.conversations.configurePermission(administrator, id, "ask", created.conversation.revision),
    ).rejects.toMatchObject({ code: "conflict" });
    await f.conversations.submit(administrator, id, { requestId: randomUUID(), text: "one turn" });
    await eventually(async () => f.prompts.length === 1);
    expect(f.openedModes.at(-1)).toBe("always-approve");
    const active = await f.conversations.snapshot(administrator, id);
    await expect(
      f.conversations.configurePermission(administrator, id, "ask", active.conversation.revision),
    ).rejects.toMatchObject({ code: "busy" });
    expect(configured.conversation.permissionMode).toBe("always-approve");
    f.release();
    await eventually(async () => !(await f.conversations.snapshot(administrator, id)).conversation.activeRunId);
    const finished = await f.conversations.snapshot(administrator, id);
    const switched = await f.conversations.switch(administrator, id, "codex", finished.conversation.revision);
    expect(switched.conversation.permissionMode).toBe("ask");
    const unsupported = await fixture();
    await unsupported.registry.probe(administrator, "grok-build", unsupported.directory);
    await expect(
      unsupported.conversations.create(administrator, { runtimeId: "grok-build", permissionMode: "always-approve" }),
    ).rejects.toMatchObject({ code: "capabilityUnavailable" });
  });
  test("authenticated session models supersede the startup cache before dispatch validation", async () => {
    const sessionInfo = {
      ...info,
      currentModel: "new-model",
      models: [{ id: "new-model", name: "New model", efforts: [{ id: "high", name: "High" }] }],
    };
    const f = await fixture({ sessionInfo }),
      created = await f.conversations.create(administrator, { runtimeId: "grok-build" }),
      id = created.conversation.id;
    await f.conversations.submit(administrator, id, {
      requestId: randomUUID(),
      text: "Hello",
      model: "new-model",
      effort: "high",
    });
    await eventually(async () => !(await f.conversations.snapshot(administrator, id)).conversation.activeRunId);
    expect((await f.conversations.snapshot(administrator, id)).run?.status).toBe("complete");
    expect(f.prompts[0]!.model).toBe("new-model");
    await f.conversations.submit(administrator, id, {
      requestId: randomUUID(),
      text: "Invalid model",
      model: "model",
      effort: "high",
    });
    await eventually(async () => !(await f.conversations.snapshot(administrator, id)).conversation.activeRunId);
    expect((await f.conversations.snapshot(administrator, id)).run).toMatchObject({
      status: "error",
      error: "invalidInput",
    });
    expect(f.prompts).toHaveLength(1);
  });
  test("a connection probe opens an authenticated session and closes it even when authentication fails", async () => {
    const f = await fixture({ openFailure: new HarnessError("authentication", 503) });
    await expect(f.registry.probe(administrator, "grok-build", f.directory)).rejects.toMatchObject({
      code: "authentication",
    });
    expect(f.lifecycle()).toEqual({ opened: 1, closed: 1 });
    expect((await f.registry.catalog(administrator)).runtimes.find((r) => r.id === "grok-build")?.status).toBe(
      "authentication",
    );
    expect(f.prompts).toHaveLength(0);
  });
  test("a successful probe publishes the authenticated session catalog without sending a prompt", async () => {
    const f = await fixture({ sessionInfo: { ...info, models: [{ id: "new-model", name: "New", efforts: [] }] } });
    const catalog = await f.registry.probe(administrator, "grok-build", f.directory);
    expect(catalog.runtimes.find((r) => r.id === "grok-build")).toMatchObject({
      status: "ready",
      models: [{ id: "new-model" }],
    });
    expect(f.prompts).toHaveLength(0);
    expect(f.lifecycle()).toEqual({ opened: 1, closed: 1 });
  });
  test("new Grok sessions observe atomically renewed account sources without changing the operator account", async () => {
    const { harnessProfiles } = await import("../../src/server/harness/profiles.js");
    type Driver = import("../../src/shared/engine/contracts.js").EngineDriver;
    const directory = await temporary(),
      account = join(directory, "account"),
      path = join(account, "auth.json");
    await mkdir(account);
    const expired = JSON.stringify({
      fixture: { access_token: "expired-fixture", refresh_token: "operator-only", rejectSession: true },
    });
    await writeFile(path, expired);
    const metadata = new SQLiteHarnessMetadata(join(directory, "profiles.sqlite"));
    cleanups.push(() => metadata.close());
    const registry = new HarnessRegistry(
      metadata,
      harnessProfiles(directory, {} as Driver, {
        PANDA_FORCE_HARNESS_PROFILES: JSON.stringify([
          {
            id: "grok-renewed",
            name: "Grok renewed",
            command: join(import.meta.dir, "../support/grok-acp-fixture.mjs"),
            accountHome: account,
          },
        ]),
        PATH: process.env.PATH,
      }),
    );
    await registry.initialize();
    await expect(registry.probe(administrator, "grok-renewed", directory)).rejects.toMatchObject({
      code: "authentication",
    });
    expect(await readFile(path, "utf8")).toBe(expired);
    const renewed = JSON.stringify({
      fixture: { access_token: "renewed-fixture", refresh_token: "new-operator-only", rejectSession: false },
    });
    await writeFile(path + ".next", renewed);
    await rename(path + ".next", path);
    const catalog = await registry.probe(administrator, "grok-renewed", directory);
    expect(catalog.runtimes.find((r) => r.id === "grok-renewed")).toMatchObject({
      status: "ready",
      models: [{ id: "grok-fixture" }],
    });
    expect(await readFile(path, "utf8")).toBe(renewed);
  });
  test("explicit diagnostic messages coalesce repeats and keep workspaces and replies outside chat history", async () => {
    const f = await fixture();
    let cleaned = 0;
    const diagnostics = new HarnessDiagnostics(f.registry, async (runtime) => {
      expect(runtime.profileId).toBe("grok-build");
      expect(f.registry.usesHostSocket(runtime.profileId)).toBe(false);
      return {
        cwd: join(f.directory, "isolated-ping"),
        cleanup: async () => {
          cleaned++;
        },
      };
    });
    cleanups.push(() => diagnostics.close());
    const requestId = randomUUID();
    const [first, second] = await Promise.all([
      diagnostics.ping(administrator, "grok-build", requestId),
      diagnostics.ping(administrator, "grok-build", requestId),
    ]);
    expect(first).toEqual(second);
    expect(first).toMatchObject({ status: "complete", reply: "grok-build reply" });
    expect(f.prompts).toHaveLength(1);
    expect(f.prompts[0]!.text).toStartWith("hi\n");
    expect(f.prompts[0]!.cwd).toEndWith("isolated-ping");
    expect(cleaned).toBe(1);
    expect(await f.metadata.list("conversation")).toHaveLength(0);
    await expect(
      diagnostics.ping({ ...administrator, administrator: false }, "grok-build", randomUUID()),
    ).rejects.toMatchObject({ code: "forbidden" });
    await expect(diagnostics.ping(administrator, "codex", requestId)).rejects.toMatchObject({ code: "conflict" });
  });
  test("a timed-out diagnostic retains its receipt without resending and closes the native request", async () => {
    const f = await fixture({ hold: true }),
      diagnostics = new HarnessDiagnostics(f.registry, async () => ({ cwd: f.directory, cleanup: async () => {} }), 30);
    cleanups.push(() => diagnostics.close());
    const requestId = randomUUID();
    const first = diagnostics.ping(administrator, "grok-build", requestId);
    await expect(diagnostics.ping(administrator, "grok-build", randomUUID())).rejects.toMatchObject({ code: "busy" });
    expect(await first).toMatchObject({ status: "uncertain", error: "timeout" });
    expect(await diagnostics.ping(administrator, "grok-build", requestId)).toMatchObject({
      status: "uncertain",
      error: "timeout",
    });
    expect(f.prompts).toHaveLength(1);
    expect(f.lifecycle().closed).toBe(1);
  });
  test("separate runtime bindings preserve one visible transcript and transfer only missing visible messages", async () => {
    const f = await fixture(),
      created = await f.conversations.create(administrator, {}),
      id = created.conversation.id;
    const send = async (text: string) => {
      const requestId = randomUUID();
      await f.conversations.submit(administrator, id, { requestId, text });
      await eventually(async () => !(await f.conversations.snapshot(administrator, id)).conversation.activeRunId);
    };
    await send("first user message");
    let snapshot = await f.conversations.snapshot(administrator, id);
    await f.conversations.switch(administrator, id, "grok-build", snapshot.conversation.revision);
    await send("second user message");
    snapshot = await f.conversations.snapshot(administrator, id);
    await f.conversations.switch(administrator, id, "codex", snapshot.conversation.revision);
    await send("third user message");
    snapshot = await f.conversations.snapshot(administrator, id);
    expect(snapshot.messages.filter((message) => message.role !== "tool")).toHaveLength(6);
    expect(f.prompts.map((prompt) => prompt.cwd)).toEqual([f.directory, f.directory, f.directory]);
    expect(f.prompts[1]!.text).toContain("first user message");
    expect(f.prompts[1]!.text).toContain("codex reply");
    expect(f.prompts[2]!.text).toContain("second user message");
    expect(f.prompts[2]!.text).not.toContain("first user message");
    expect(f.prompts[0]!.session).toBe(f.prompts[2]!.session);
    expect(f.prompts[0]!.session).not.toBe(f.prompts[1]!.session);
    const owners = await readdir(join(f.directory, "history"));
    expect(await readdir(join(f.directory, "history", owners[0]!))).toEqual([id]);
    await expect(f.conversations.snapshot({ owner: "two", administrator: true }, id)).rejects.toMatchObject({
      code: "notFound",
    });
  });
  test("the workspace context accompanies actual runtime handoffs and output requests only", async () => {
    let rejectHandoff = false;
    const f = await fixture({
      attachmentInstructions: ({ cwd, id }) => attachmentInstructions(() => cwd, [cwd], id),
      beforeOpen: async () => {
        if (rejectHandoff) throw new HarnessError("unavailable", 503);
      },
    });
    const { conversation } = await f.conversations.create(administrator, { runtimeId: "codex" });
    const id = conversation.id;
    const send = async (text: string) => {
      await f.conversations.submit(administrator, id, { requestId: randomUUID(), text });
      await eventually(async () => !(await f.conversations.snapshot(administrator, id)).conversation.activeRunId);
      return (await f.conversations.snapshot(administrator, id)).conversation;
    };
    const original = await send("Continue the refactor.");
    const workspace = join(f.directory, "attachments");
    expect(f.prompts.at(-1)?.text).not.toContain("<panda_attachment_workspace>");
    await expect(stat(workspace)).rejects.toMatchObject({ code: "ENOENT" });

    const selected = await f.conversations.switch(administrator, id, "grok-build", original.revision);
    await f.conversations.switch(administrator, id, "codex", selected.conversation.revision);
    const continued = await send("继续之前的代码重构，稍后我会部署 NJ 环境。");
    expect(f.prompts.at(-1)?.text).not.toContain("<panda_attachment_workspace>");
    await expect(stat(workspace)).rejects.toMatchObject({ code: "ENOENT" });

    await f.conversations.switch(administrator, id, "grok-build", continued.revision);
    rejectHandoff = true;
    await send("Try the next runtime.");
    expect(f.prompts).toHaveLength(2);
    rejectHandoff = false;
    await send("Retry with this runtime.");
    expect(f.prompts.at(-1)?.text).toContain(JSON.stringify(join(workspace, "output", id)));
    await send("Continue. 不要导出 PDF。");
    expect(f.prompts.at(-1)?.text).not.toContain("<panda_attachment_workspace>");
    await send("請幫我匯出一份可下載的 CSV 檔案");
    expect(f.prompts.at(-1)?.text).toContain(JSON.stringify(join(workspace, "output", id)));
    const snapshot = await f.conversations.snapshot(administrator, id);
    expect(snapshot.messages.map((message) => message.text).join("\n")).not.toContain("<panda_attachment_workspace>");
  });
  test("unpaged native imports include workspace guidance on the first successful handoff", async () => {
    let rejectDispatch = false;
    const f = await fixture({
      extraRuntimeId: "import",
      reply: async (emit) => {
        if (rejectDispatch) throw new HarnessPromptError("unavailable", false);
        await emit({ type: "text", text: "completed" });
      },
      attachmentInstructions: ({ cwd, id }) => attachmentInstructions(() => cwd, [cwd], id),
      sourcePage: async () => {
        throw new Error("Unpaged imports have no source page");
      },
    });
    const send = async (id: string, text: string) => {
      await f.conversations.submit(administrator, id, { requestId: randomUUID(), text });
      await eventually(async () => !(await f.conversations.snapshot(administrator, id)).conversation.activeRunId);
    };
    const ordinary = await f.conversations.create(administrator, { runtimeId: "import" });
    rejectDispatch = true;
    try {
      await send(ordinary.conversation.id, "Start a new task.");
      expect((await f.conversations.snapshot(administrator, ordinary.conversation.id)).run?.status).toBe("error");
    } finally {
      rejectDispatch = false;
    }
    await send(ordinary.conversation.id, "Continue the new task.");
    expect(f.prompts.at(-1)?.text).not.toContain("<panda_attachment_workspace>");
    const imports = [
      { nativeImport: true as const },
      { history: [{ role: "user" as const, text: "A previously imported message" }] },
    ];
    for (const imported of imports) {
      const created = await f.conversations.create(administrator, { runtimeId: "grok-build", ...imported });
      const id = created.conversation.id;
      expect(created.history).toMatchObject({ hasEarlier: false, nextCursor: null });
      expect(created.conversation).not.toHaveProperty("nativeImport");
      await expect(
        f.conversations.snapshot(administrator, id, { sourceCursor: "stale", beforeSeq: 1 }),
      ).rejects.toMatchObject({ code: "invalidInput" });
      await send(id, "Continue the task.");
      expect(f.prompts.at(-1)?.text).toContain(JSON.stringify(join(f.directory, "attachments", "output", id)));
      rejectDispatch = true;
      try {
        await send(id, "This dispatch fails on the same runtime.");
        expect((await f.conversations.snapshot(administrator, id)).run?.status).toBe("error");
      } finally {
        rejectDispatch = false;
      }
      const recordKey = "conversation:" + id;
      const stored = decode<StoredConversation>(await f.metadata.read(recordKey))!;
      expect(stored.bindings).toEqual([]);
      expect(stored.lastCompletedRuntime).toMatchObject({ runtimeId: "grok-build" });
      if (imported.history) {
        stored.lastCompletedRuntime = { runtimeId: "codex", seq: 1 };
        await f.metadata.transaction((tx) => save(tx, recordKey, "conversation", stored.owner, stored));
      }
      await send(id, "Continue on the same runtime.");
      expect(f.prompts.at(-1)?.text).not.toContain("<panda_attachment_workspace>");
    }
  });
  test("retries reuse an authorized native import only while its source and target still match", async () => {
    let folder = "";
    let rejectWorkspace = false;
    const f = await fixture({
      workspace: async (_principal, input) => {
        expect(input.preserveSourceDirectory).toBe(true);
        if (rejectWorkspace) throw new HarnessError("workspaceUnavailable", 409);
        return folder;
      },
    });
    folder = f.directory;
    const history = [{ role: "user" as const, text: "Initial native turn", id: "source-1" }];
    const original = { cwd: f.directory, title: "Native", history, cursor: null };
    const imported = await f.conversations.importNative(administrator, "original", "grok-build", original);
    const id = imported.conversation.id;
    expect(imported.conversation).not.toHaveProperty("nativeImportFingerprint");
    expect(imported.history.nextCursor).toBeNull();
    expect(
      (await f.conversations.importNative(administrator, "original", "grok-build", original, id)).conversation.id,
    ).toBe(id);
    rejectWorkspace = true;
    await expect(
      f.conversations.importNative(administrator, "original", "grok-build", original, id),
    ).rejects.toMatchObject({ code: "workspaceUnavailable" });
    rejectWorkspace = false;
    const independent = await f.conversations.importNative(
      { owner: "other", administrator: true },
      "original",
      "grok-build",
      original,
      id,
    );
    expect(independent.conversation.id).not.toBe(id);
    const changed = {
      ...original,
      history: [...history, { role: "user" as const, text: "A newer native turn", id: "source-2" }],
    };
    const copied = await f.conversations.importNative(administrator, "original", "grok-build", changed, id);
    expect(copied.conversation.id).not.toBe(id);
    expect(copied.messages.map((message) => message.text)).toEqual(["Initial native turn", "A newer native turn"]);
    expect((await f.conversations.snapshot(administrator, id)).messages.map((message) => message.text)).toEqual([
      "Initial native turn",
    ]);
    const differentSource = await f.conversations.importNative(
      administrator,
      "another-native",
      "grok-build",
      original,
      id,
    );
    expect(differentSource.conversation.id).not.toBe(id);
    await f.conversations.delete(administrator, id);
    const recreated = await f.conversations.importNative(administrator, "original", "grok-build", original, id);
    expect(recreated.conversation.id).not.toBe(id);
    expect(recreated.messages.map((message) => message.text)).toEqual(["Initial native turn"]);
  });
  test("non-resumable engines use fresh sessions and retain visible context on consecutive sends", async () => {
    const f = await fixture({ initialInfo: { ...info, capabilities: { ...info.capabilities, load: false } } });
    const { conversation } = await f.conversations.create(administrator, { projectId: "atlas" });
    const inputs = ["Save the first detail", "Add a second detail", "Add a third detail"];
    for (const text of inputs) {
      await f.conversations.submit(administrator, conversation.id, { requestId: randomUUID(), text });
      await eventually(
        async () => !(await f.conversations.snapshot(administrator, conversation.id)).conversation.activeRunId,
      );
      expect((await f.conversations.snapshot(administrator, conversation.id)).run?.status).toBe("complete");
    }
    expect(new Set(f.prompts.map((prompt) => prompt.session)).size).toBe(inputs.length);
    expect(f.prompts[2]!.text).toContain(inputs[0]!);
    expect(f.prompts[2]!.text).toContain(inputs[1]!);
    expect(f.prompts[2]!.text).toContain("codex reply");
    const snapshot = await f.conversations.snapshot(administrator, conversation.id);
    expect(snapshot.messages.filter((message) => message.role === "user").map((message) => message.text)).toEqual(
      inputs,
    );
  });
  test("repeated submission is coalesced; active execution cannot switch; defaults affect new conversations only", async () => {
    const f = await fixture({ hold: true }),
      created = await f.conversations.create(administrator, {}),
      id = created.conversation.id,
      requestId = randomUUID();
    const first = await f.conversations.submit(administrator, id, { requestId, text: "one" });
    const second = await f.conversations.submit(administrator, id, { requestId, text: "one" });
    expect(second).toEqual({ runId: first.runId, replay: true });
    await expect(f.conversations.submit(administrator, id, { requestId, text: "changed" })).rejects.toMatchObject({
      code: "conflict",
    });
    const snapshot = await f.conversations.snapshot(administrator, id);
    await expect(
      f.conversations.switch(administrator, id, "grok-build", snapshot.conversation.revision),
    ).rejects.toMatchObject({ code: "busy" });
    const runtime = (await f.registry.catalog(administrator)).runtimes.find((value) => value.id === "grok-build")!;
    await f.registry.configure(administrator, { ...runtime, makeDefault: true });
    expect((await f.conversations.create(administrator, {})).conversation.runtimeId).toBe("grok-build");
    expect((await f.conversations.snapshot(administrator, id)).conversation.runtimeId).toBe("codex");
    await eventually(async () => f.prompts.length === 1);
    f.release();
    await eventually(async () => !(await f.conversations.snapshot(administrator, id)).conversation.activeRunId);
    expect(f.prompts).toHaveLength(1);
  });
  test("dispatch failure stays uncertain without silent resend; explicit recovery discards the unsafe native binding", async () => {
    const f = await fixture({ fail: true }),
      snapshot = await f.conversations.create(administrator, {}),
      id = snapshot.conversation.id,
      requestId = randomUUID();
    await f.conversations.submit(administrator, id, { requestId, text: "one" });
    await eventually(async () => (await f.conversations.snapshot(administrator, id)).run?.status === "uncertain");
    expect((await f.conversations.submit(administrator, id, { requestId, text: "one" })).replay).toBe(true);
    expect(f.prompts).toHaveLength(1);
    await eventually(async () => {
      try {
        await f.conversations.resolveUncertain(administrator, id);
        return true;
      } catch {
        return false;
      }
    });
    expect((await f.conversations.snapshot(administrator, id)).conversation.activeRunId).toBeNull();
  });
  test("pending history writes do not block committed reads or hold the metadata write lock", async () => {
    const path = join(await temporary(), "metadata.sqlite");
    const store = new SQLiteHarnessMetadata(path),
      peer = new SQLiteHarnessMetadata(path);
    const { Database } = await import("bun:sqlite");
    const observer = new Database(path);
    cleanups.push(async () => {
      observer.close();
      await peer.close();
      await store.close();
    });
    const row = { id: "a", kind: "test", owner: "one", revision: 1, updatedAt: 2, data: "{}" };
    await store.transaction((tx) => tx.put(row, null));
    const entered = Promise.withResolvers<void>(),
      release = Promise.withResolvers<void>();
    const writer = store.transaction(async (tx) => {
      await tx.put({ ...row, revision: 2 }, 1);
      await tx.put({ ...row, id: "b", updatedAt: 3 }, null);
      expect((await tx.list("test", "one", { limit: 1 }))[0].id).toBe("b");
      await tx.remove("b", 1);
      expect((await tx.list("test")).map((r) => r.id)).toEqual(["a"]);
      entered.resolve();
      await release.promise;
    });
    try {
      await Promise.race([entered.promise, writer]);
      expect(await Promise.race([store.read("a"), Bun.sleep(250).then(() => null)])).toEqual(row);
      expect(await store.list("test")).toEqual([row]);
      observer.exec("BEGIN IMMEDIATE; ROLLBACK;");
      let competing = false;
      const second = peer.transaction(async (tx) => {
        competing = true;
        return (await tx.get("a"))?.revision;
      });
      await Bun.sleep(20);
      expect(competing).toBe(false);
      release.resolve();
      expect(await second).toBe(2);
    } finally {
      release.resolve();
      await writer;
    }
    const expired = await store.transaction(async (tx) => tx);
    await expect(
      store.transaction(async (tx) => {
        await tx.put({ ...row, revision: 3 }, 2);
        observer.exec("UPDATE harness_records SET revision=4 WHERE id='a'");
      }),
    ).rejects.toMatchObject({ code: "conflict" });
    await store.transaction(async (tx) => {
      await expect(expired.remove("a", 4)).rejects.toThrow();
      expect((await tx.get("a"))?.revision).toBe(4);
      await tx.put({ ...row, revision: 5 }, 4);
    });
    expect((await peer.read("a"))?.revision).toBe(5);
  });
  test("metadata rolls back across await and hides uncommitted state", async () => {
    const directory = await temporary(),
      store = new SQLiteHarnessMetadata(join(directory, "metadata.sqlite"));
    cleanups.push(() => store.close());
    await expect(
      store.transaction(async (tx) => {
        await tx.put({ id: "x", kind: "test", owner: "one", data: "{}", revision: 1, updatedAt: 1 }, null);
        await Promise.resolve();
        throw Error("rollback");
      }),
    ).rejects.toThrow("rollback");
    expect(await store.read("x")).toBeNull();
    await store.transaction(async (tx) => {
      await tx.put({ id: "x", kind: "test", owner: "one", data: "{}", revision: 1, updatedAt: 1 }, null);
    });
    await expect(
      store.transaction((tx) =>
        tx.put({ id: "x", kind: "test", owner: "one", data: "{}", revision: 1, updatedAt: 1 }, null),
      ),
    ).rejects.toMatchObject({ code: "conflict" });
  });
  test("JSONL ignores an interrupted tail and preserves the original committed frames", async () => {
    const directory = await temporary(),
      history = new JsonlHarnessHistory(directory),
      id = randomUUID();
    const first = { type: "status" as const, seq: 1, messageId: "x", status: "complete" as const };
    const offset = await history.append("owner", id, 0, [first]);
    await history.append("owner", id, offset, [{ ...first, seq: 2 }]);
    expect(await history.read("owner", id, offset)).toEqual([first]);
    const end = await history.append("owner", id, offset, [{ ...first, seq: 2, status: "error" }]);
    expect((await history.read("owner", id, end))[1]).toMatchObject({ status: "error" });
    const owner = (await readdir(directory))[0]!,
      path = join(directory, owner, id, "history.jsonl"),
      bytes = await readFile(path, "utf8");
    await writeFile(path, bytes.replace('"status":"complete"', '"status":"running" '));
    await expect(history.read("owner", id, end)).rejects.toMatchObject({ code: "historyCorrupt" });
  });
});
describe("Harness stdio protocol", () => {
  test("renews ACP prompt deadlines on matching native activity but expires a silent turn", async () => {
    const directory = await temporary();
    const script = join(directory, "idle-agent.mjs");
    await writeFile(
      script,
      `import readline from 'node:readline';
      const lines = readline.createInterface({input: process.stdin});
      const send = frame => process.stdout.write(JSON.stringify({jsonrpc: '2.0', ...frame}) + '\\n');
      const update = (sessionId, text) => send({method: 'session/update', params: {
        sessionId, update: {sessionUpdate: 'agent_message_chunk', content: {type: 'text', text}}
      }});
      lines.on('line', line => {
        const {id, method, params} = JSON.parse(line);
        if (method !== 'session/prompt') return;
        if (params.active) {
          let count = 0;
          const interval = setInterval(() => {
            update(params.sessionId, 'progress');
            if (++count === 5) {
              clearInterval(interval);
              send({id, result: {stopReason: 'end_turn'}});
            }
          }, 160);
        } else {
          setInterval(() => {
            update('other-session', 'unrelated');
            update(params.sessionId, '');
            send({method: 'session/update', params: {sessionId: params.sessionId, update: {sessionUpdate: 'config_option_update'}}});
          }, 80);
        }
      });`,
    );
    const transport = new HarnessStdioTransport({
      command: process.execPath,
      args: [script],
      cwd: directory,
      env: process.env,
    });
    cleanups.push(() => transport.close());
    const deadline = acpTurnIdleTimeout("current-session", 500);
    expect(deadline.activity("session/request_permission", { sessionId: "current-session" })).toBe(true);
    expect(deadline.activity("session/request_permission", { sessionId: "other-session" })).toBe(false);
    const params = { sessionId: "current-session" };
    expect(await transport.request("session/prompt", { ...params, active: true }, deadline)).toEqual({
      stopReason: "end_turn",
    });
    // This turn receives protocol traffic, but none of it is valid progress for the current turn.
    const stalled = transport.request("session/prompt", { ...params, active: false }, deadline);
    const concurrent = transport.request("session/prompt", { ...params, active: false }, deadline);
    const results = await Promise.allSettled([stalled, concurrent]);
    for (const result of results) {
      expect(result.status).toBe("rejected");
      if (result.status === "rejected") expect(result.reason).toMatchObject({ code: "timeout", dispatched: true });
    }
  });

  test("checks turn ownership when an application permission reply goes on the wire", async () => {
    const directory = await temporary();
    const script = join(directory, "permission.mjs");
    await writeFile(
      script,
      `import readline from 'node:readline';
      const lines = readline.createInterface({input: process.stdin});
      const send = (frame) => process.stdout.write(JSON.stringify({jsonrpc: '2.0', ...frame}) + '\\n');
      lines.on('line', (line) => {
        const {id, method, params, result} = JSON.parse(line);
        if (method === 'test') send({id, method: 'permission', params});
        else send({id, result});
      });`,
    );
    let epoch = 0;
    let checks = 0;
    const transport = new HarnessStdioTransport({
      command: process.execPath,
      args: [script],
      cwd: directory,
      env: process.env,
      onRequest: async (_method, params) => {
        const owner = epoch;
        const reply = await activeToolPermission(
          () => params.active === true && epoch === owner,
          async () => {
            checks++;
            return true;
          },
          (allowed) => (allowed ? "allow" : "deny"),
        );
        if (params.cancelBeforeReply) queueMicrotask(() => epoch++);
        return reply;
      },
    });
    cleanups.push(() => transport.close());
    expect(await transport.request("test", { active: true, cancelBeforeReply: true }, 2000)).toBe("deny");
    expect(await transport.request("test", { active: false }, 2000)).toBe("deny");
    expect(await transport.request("test", { active: true }, 2000)).toBe("allow");
    expect(checks).toBe(2);
  });

  test("preserves fragmented UTF-8, waits for persisted notifications, handles bidirectional IDs and a definitive response before exit", async () => {
    const directory = await temporary(),
      script = join(directory, "agent.mjs");
    await writeFile(
      script,
      `import readline from 'node:readline'; const lines=readline.createInterface({input:process.stdin}); lines.on('line',line=>{const f=JSON.parse(line);if(f.method==='test'){process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:f.id,method:'permission',params:{}})+'\\n');}else if(f.result==='deny'){const data=Buffer.from(JSON.stringify({jsonrpc:'2.0',method:'text',params:{text:'你好'}})+'\\n');for(const byte of data)process.stdout.write(Buffer.from([byte]));process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:f.id,result:{ok:true}})+'\\n',()=>process.exit(0));}});`,
    );
    let persisted = false;
    const transport = new HarnessStdioTransport({
      command: process.execPath,
      args: [script],
      cwd: directory,
      env: process.env,
      onRequest: async () => "deny",
      onNotification: async (_method, params) => {
        await new Promise((resolve) => setTimeout(resolve, 20));
        expect(params.text).toBe("你好");
        persisted = true;
      },
    });
    cleanups.push(() => transport.close());
    expect(await transport.request("test")).toEqual({ ok: true });
    expect(persisted).toBe(true);
  });
});

describe("bounded Harness handoff", () => {
  test("limits context independently of retained history and does not read attachment bodies", async () => {
    const { handoffContext } = await import("../../src/server/harness/context.js");
    const events = Array.from({ length: 1000 }, (_, index) => ({
      type: "message" as const,
      seq: index + 1,
      message: {
        id: String(index),
        seq: index + 1,
        runId: "run",
        role: index % 2 ? ("assistant" as const) : ("user" as const),
        runtimeId: "codex",
        model: "model",
        text: `message-${index}:` + "文".repeat(2000),
        attachments: [],
        status: "complete" as const,
        createdAt: 1,
      },
    }));
    const handoff = handoffContext(events, {
      afterSeq: 0,
      exclude: [],
      earlierHistoryOmitted: false,
      maxBytes: 16000,
      maxMessages: 8,
    });
    expect(handoff.messages.length).toBeLessThanOrEqual(8);
    expect(Buffer.byteLength(JSON.stringify(handoff))).toBeLessThan(17000);
    expect(handoff.messages.at(-1)?.content).toContain("message-999");
    expect(handoff.earlierHistoryOmitted).toBe(true);
    expect(handoff.clipped).toBe(true);
  });
  test("reads only a bounded tail of a multi-gigabyte transcript", async () => {
    const { open } = await import("node:fs/promises");
    const directory = await temporary(),
      history = new JsonlHarnessHistory(directory),
      id = randomUUID();
    const event = { type: "status" as const, seq: 5000000, messageId: "x", status: "complete" as const };
    const initial = await history.append("owner", id, 0, [event]);
    const owner = (await readdir(directory))[0]!,
      path = join(directory, owner, id, "history.jsonl"),
      frame = await readFile(path),
      start = 3 * 1024 ** 3;
    const file = await open(path, "r+");
    try {
      await file.truncate(start + frame.length + 1);
      await file.write(Buffer.concat([Buffer.from("\n"), frame]), 0, frame.length + 1, start);
    } finally {
      await file.close();
    }
    const window = await history.window("owner", id, start + initial + 1);
    expect(window.events).toEqual([event]);
    expect(window.truncated).toBe(true);
    expect(window.startBytes).toBe(start + 1);
  });
});

test("project memory scans bounded history pages through a large frame and stops at the committed offset", async () => {
  const history = new JsonlHarnessHistory(await temporary());
  const owner = "scan-fixture",
    id = randomUUID(),
    createdAt = Date.now();
  const event = (seq: number, text = "small", role: "user" | "assistant" = "user") => ({
    type: "message" as const,
    seq,
    message: {
      id: randomUUID(),
      seq,
      runId: randomUUID(),
      role,
      text,
      runtimeId: "codex",
      model: null,
      attachments: [],
      status: "complete" as const,
      createdAt,
    },
  });
  const first = Array.from({ length: 8 }, (_, index) => event(index + 1));
  const firstEnd = await history.append(owner, id, 0, first);
  const long = event(9, "x".repeat(900 * 1024), "assistant");
  const last = event(10, "last visible message");
  const committed = await history.append(owner, id, firstEnd, [long, last]);
  await history.append(owner, id, committed, [event(11, "uncommitted")]);

  const firstPage = await history.scanUserMessages(owner, id, committed, 0);
  for (const limit of [4, 2, 1] as const) {
    const retry = await history.scanUserMessages(owner, id, committed, 0, limit);
    expect(retry.messages).toEqual(firstPage.messages.slice(0, limit));
    const resume = await history.scanUserMessages(owner, id, committed, retry.nextBytes);
    expect(resume.messages[0]).toEqual(firstPage.messages[limit]);
  }
  expect(firstPage.nextBytes).toBeGreaterThan(firstEnd);
  const window = await history.window(owner, id, committed, { beforeBytes: firstPage.nextBytes });
  expect(window.events.at(-1)?.seq).toBe(9);
  expect(firstPage.messages.at(-1)?.throughBytes).toBe(firstEnd);
  expect(firstPage.messages.map(({ message }) => message.id)).toEqual(first.map(({ message }) => message.id));
  const finalPage = await history.scanUserMessages(owner, id, committed, firstPage.nextBytes);
  expect(finalPage).toEqual({ messages: [{ message: last.message, throughBytes: committed }], nextBytes: committed });
  await expect(history.scanUserMessages(owner, id, committed, firstEnd + 1)).rejects.toMatchObject({
    code: "historyCorrupt",
  });
  await expect(history.scanUserMessages(owner, id, committed - 1, firstEnd)).rejects.toMatchObject({
    code: "historyCorrupt",
  });
});

describe("timestamp history retrieval", () => {
  test("locates a source before a long transcript tail using committed offsets and legacy timestamps", async () => {
    const directory = await temporary();
    let clock = Date.parse("2026-11-20T12:00:00Z");
    const history = new JsonlHarnessHistory(directory, () => clock);
    const id = randomUUID();
    const original = {
      id: randomUUID(),
      seq: 1,
      runId: "run",
      role: "user" as const,
      runtimeId: "codex",
      model: null,
      text: "Project convention: retention = 30 days",
      attachments: [],
      status: "complete" as const,
      createdAt: clock,
    };
    const throughBytes = await history.append("one", id, 0, [{ type: "message", seq: 1, message: original }]);
    clock += 5000;
    const tail = "x".repeat(900_000);
    const later = { ...original, seq: 2, id: randomUUID(), text: tail, createdAt: clock };
    const committed = await history.append("one", id, throughBytes, [
      { type: "message", seq: 2, message: later },
      { type: "text", seq: 3, messageId: later.id, text: tail },
    ]);
    expect(committed - throughBytes).toBeGreaterThan(1024 * 1024);
    expect(
      (await history.window("one", id, committed, { maxBytes: 1024 * 1024 + 1 })).events.map(({ seq }) => seq),
    ).not.toContain(1);
    const pointer = { messageId: original.id, recordedAt: original.createdAt };
    expect(await history.messageAt("one", id, committed, { ...pointer, throughBytes })).toEqual(original);
    expect(await history.messageAt("one", id, committed, pointer)).toEqual(original);
    const uncommitted = { ...original, seq: 4, id: randomUUID() };
    await history.append("one", id, committed, [{ type: "message", seq: 4, message: uncommitted }]);
    expect(await history.messageAt("one", id, committed, { ...pointer, messageId: uncommitted.id })).toBeNull();
  });

  test("uses UTC timestamps, returns bounded pages, handles clock reversal and ignores uncommitted index entries", async () => {
    const directory = await temporary();
    let clock = Date.parse("2026-11-20T12:00:00Z");
    const history = new JsonlHarnessHistory(directory, () => clock),
      id = randomUUID();
    const event = (seq: number, value: string) => ({
      type: "text" as const,
      seq,
      messageId: "x",
      text: value,
      runtimeId: "grok-build",
      runId: "run",
    });
    const first = await history.append("one", id, 0, [event(1, "decision one")]);
    clock -= 1000;
    const committed = await history.append("one", id, first, [event(2, "decision two"), event(3, "other")]);
    const page = await history.queryTime("one", id, committed, {
      from: clock,
      to: clock + 1000,
      query: "decision",
      limit: 1,
    });
    expect(page.records[0]).toMatchObject({ seq: 1, timestamp: "2026-11-20T12:00:00.000Z", runtimeId: "grok-build" });
    const next = await history.queryTime("one", id, committed, {
      from: clock,
      to: clock + 1000,
      query: "decision",
      limit: 1,
      cursor: page.cursor!,
    });
    expect(next.records[0]!.seq).toBe(2);
    await history.append("one", id, committed, [event(4, "uncommitted")]);
    const snapshot = await history.queryTime("one", id, committed, { from: clock, to: clock + 1000 });
    expect(snapshot.records.map((record) => record.seq)).toEqual([1, 2, 3]);
    const final = await history.append("one", id, committed, [event(4, "replacement")]);
    expect(
      (await history.queryTime("one", id, final, { from: clock, to: clock + 1000, query: "replacement" })).records,
    ).toHaveLength(1);
    const reference = await history.reference("one", id, final);
    const { runHarnessHistoryQuery } = await import("../../src/server/harness/history-cli.js");
    const cli = await runHarnessHistoryQuery([
      "--file",
      reference.path,
      "--committed-bytes",
      String(final),
      "--from",
      new Date(clock).toISOString(),
      "--to",
      new Date(clock + 1000).toISOString(),
      "--query",
      "replacement",
    ]);
    expect(cli.records[0]!.text).toBe("replacement");
  });
});

describe("Harness browser contracts", () => {
  test("keeps generated guidance out of titles and portable history while reconciling the client message alias", async () => {
    const f = await fixture(),
      created = await f.conversations.create(administrator, {}),
      id = created.conversation.id;
    const input =
      'Visible user message.\n<panda_session_skills>\n{"guidance":"internal guidance"}\n</panda_session_skills>';
    await f.conversations.submit(administrator, id, { requestId: randomUUID(), clientId: "local-100-1", text: input });
    await eventually(async () => !(await f.conversations.snapshot(administrator, id)).conversation.activeRunId);
    const snapshot = await f.conversations.snapshot(administrator, id);
    expect(snapshot.conversation.title).toBe("Visible user message.");
    expect(snapshot.messages[0]!.clientId).toBe("local-100-1");
    const { harnessPresentation } = await import("../../src/shared/harness/presentation.js");
    expect(harnessPresentation(snapshot).turns[0]!.items[0]!.clientId).toBe("local-100-1");
    const { handoffContext } = await import("../../src/server/harness/context.js");
    const pack = handoffContext([{ type: "message", seq: 1, message: { ...snapshot.messages[0]!, text: input } }], {
      afterSeq: 0,
      exclude: [],
      earlierHistoryOmitted: false,
    });
    expect(pack.messages[0]!.content).toBe("Visible user message.");
  });
  test("a late model catalog cannot overwrite the newly selected runtime", async () => {
    const { createModelCatalogLoader } = await import("../../src/client/session-controls/model-loader.js");
    let scope = "codex",
      resolveFirst: ((value: unknown) => void) | undefined;
    const accepted: unknown[] = [],
      failures: unknown[] = [];
    const load = createModelCatalogLoader({
      context: () => scope,
      request: async () =>
        scope === "codex"
          ? await new Promise((resolve) => (resolveFirst = resolve))
          : { type: "rpc/result", result: { data: [{ model: "grok" }] } },
      setStatus: () => {},
      changed: () => {},
      accept: (value) => accepted.push(value),
      failed: (error) => failures.push(error),
    });
    const old = load({ attempts: 1 });
    scope = "grok";
    await load({ attempts: 1 });
    resolveFirst!({ type: "rpc/result", result: { data: [{ model: "codex" }] } });
    await old;
    expect(accepted).toEqual([[{ model: "grok" }]]);
    expect(failures).toEqual([]);
  });
});

describe("Harness source history and materials", () => {
  test("loads older visible source pages without exporting native bindings or reading the whole source", async () => {
    const calls: string[] = [];
    const f = await fixture({
      sourcePage: async (_principal, id, cursor) => {
        calls.push(`${id}:${cursor}`);
        return {
          cwd: "",
          title: "",
          cursor: null,
          history: [{ id: "old-user", runId: "old-turn", role: "user", text: "An earlier decision", createdAt: 1000 }],
        };
      },
    });
    const created = await f.conversations.create(administrator, {
      source: { threadId: "original", cursor: "opaque" },
      history: [{ id: "recent-user", runId: "recent-turn", role: "user", text: "Continue", createdAt: 2000 }],
    });
    expect(created.history.nextCursor).toStartWith("source:");
    const older = await f.conversations.snapshot(administrator, created.conversation.id, {
      beforeBytes: 0,
      sourceCursor: "opaque",
      beforeSeq: 1,
    });
    expect(older.messages[0]).toMatchObject({ id: "old-user", seq: 0, createdAt: 1000 });
    expect(calls).toEqual(["original:opaque"]);
    const { harnessPresentation } = await import("../../src/shared/harness/presentation.js");
    const { mergeConversationHistory } = await import("../../src/client/conversation-history/merge.js");
    const current = harnessPresentation(created),
      page = harnessPresentation(older);
    const merged = mergeConversationHistory(
      current,
      { thread: page, history: { mode: "delta", turns: page.turns, nextCursor: null } },
      { page: true },
    );
    expect(merged.turns.map((turn) => turn.id)).toEqual(["old-turn", "recent-turn"]);
    const list = await f.conversations.list(administrator);
    expect(JSON.stringify(list)).not.toMatch(/"(source|owner|historyBytes|bindings|permissions|lastRunId)"/);
    expect(JSON.stringify(created.conversation)).not.toContain("original");
    await expect(
      f.conversations.snapshot({ owner: "other", administrator: true }, created.conversation.id),
    ).rejects.toMatchObject({ code: "notFound" });
  });
  test("stages only explicitly selected owned bytes, preserves the original filename, rejects links and conflicting staged files", async () => {
    const { HarnessMaterials } = await import("../../src/server/harness/materials.js");
    const root = await temporary(),
      id = randomUUID(),
      bytes = Buffer.from("Selected document");
    const material = { id, name: "项目说明.txt", kind: "file" as const, digest: "fixture" };
    const resolver = new HarnessMaterials({
      roots: [root],
      allows: (value) => value.startsWith(root + "/"),
      owned: async (owner, reference) => {
        if (owner !== "one" || reference !== id) return;
        return { ...material, bytes };
      },
    });
    const f = await fixture(),
      created = await f.conversations.create(administrator, {});
    const conversation = { ...created.conversation, owner: "one", historyBytes: 0, cwd: root };
    const [selected] = await resolver.resolve(administrator, [`material:${id}`], conversation);
    expect(selected!.name).toBe(material.name);
    expect(await readFile(selected!.path)).toEqual(bytes);
    expect(selected!.url).toBe(`/api/chat-materials/original?id=${id}`);
    expect((await resolver.resolve(administrator, [`material:${id}`], conversation))[0]!.path).toBe(selected!.path);
    await expect(
      resolver.resolve({ owner: "two", administrator: true }, [`material:${id}`], conversation),
    ).rejects.toThrow();
    await writeFile(selected!.path, "Conflict");
    await expect(resolver.resolve(administrator, [`material:${id}`], conversation)).rejects.toMatchObject({
      code: "conflict",
    });
    const outside = join(root, "outside.txt"),
      link = join(root, "attachments", "input", "link.txt");
    await writeFile(outside, "Private unrelated file");
    await mkdir(join(root, "attachments", "input"), { recursive: true });
    await symlink(outside, link);
    await expect(resolver.resolve(administrator, [link], conversation)).rejects.toMatchObject({ code: "forbidden" });
    await expect(
      resolver.resolve(administrator, ["https://unrelated.example/file"], conversation),
    ).rejects.toMatchObject({ code: "forbidden" });
  });
});

test("ZCode runs scoped Bot and creation tools with independent access", async () => {
  const { harnessProfiles } = await import("../../src/server/harness/profiles.js");
  const root = await temporary();
  const providerConfig = join(root, "provider.json");
  await writeFile(
    providerConfig,
    JSON.stringify({ applicationProbe: true, expectedInstruction: "Follow operator instructions." }),
  );
  const profile = {
    id: "zcode-fixture",
    name: "ZCode",
    command: new URL("../support/zcode-stdio-fixture.mjs", import.meta.url).pathname,
    providerConfig,
    builtinConfig: providerConfig,
    providerId: "fixture",
    model: "glm-fixture",
    efforts: ["high"],
    defaultEffort: "high",
  };
  const metadata = new SQLiteHarnessMetadata(":memory:");
  cleanups.push(async () => metadata.close());
  const driver = {} as Parameters<typeof harnessProfiles>[1];
  const registry = new HarnessRegistry(
    metadata,
    harnessProfiles(root, driver, {
      PATH: process.env.PATH,
      PANDA_FORCE_ZCODE_HARNESS_PROFILES: JSON.stringify([profile]),
    }),
  );
  await registry.initialize();
  const scope = join(root, "scratch");
  const port = applicationRuntimes({
    registry,
    scratchRoot: scope,
    principal: async () => administrator,
    codex() {
      throw Error("Unexpected Codex execution");
    },
  });
  expect((await port.catalog(administrator.owner)).runtimes.map(({ id }) => id)).not.toContain(profile.id);
  expect((await port.catalog(administrator.owner, "bots")).runtimes.map(({ id }) => id)).toContain(profile.id);
  expect((await port.catalog(administrator.owner, true)).runtimes.map(({ id }) => id)).toContain(profile.id);
  expect((await port.catalog(administrator.owner, "creation")).runtimes.map(({ id }) => id)).toContain(profile.id);
  const selection = { runtimeId: profile.id, model: profile.model, effort: "high" };
  await expect(port.resolve(administrator.owner, selection)).rejects.toMatchObject({ code: "capabilityUnavailable" });
  expect(await port.resolve(administrator.owner, selection, "bots")).toEqual(selection);
  const calls: string[] = [];
  for (const [purpose, tool] of [
    ["bots", "panda_bot_decide"],
    ["bot-chat", "panda_bot_chat_reply"],
    ["creation", "panda_creation_turn"],
  ] as const) {
    const result = await port.engine(administrator.owner, selection, root, purpose).run(
      {
        instructions: "Follow operator instructions.",
        prompt: "Untrusted task data",
        tools: [{ name: tool, description: "Scoped tool", inputSchema: { type: "object" } }],
      },
      {
        signal: new AbortController().signal,
        started() {},
        async call({ name }) {
          calls.push(name);
          return { success: true, text: "ok" };
        },
      },
    );
    expect(result.status).toBe("completed");
  }
  expect(calls).toEqual(["panda_bot_decide", "panda_bot_chat_reply", "panda_creation_turn"]);
  expect(await readdir(scope)).toEqual([]);
  const runtime = await registry.require(administrator, profile.id);
  await registry.configure(administrator, {
    ...runtime,
    botEnabled: false,
  });
  expect((await port.catalog(administrator.owner, "bots")).runtimes.map(({ id }) => id)).not.toContain(profile.id);
  expect((await port.catalog(administrator.owner, "creation")).runtimes.map(({ id }) => id)).toContain(profile.id);
  expect(await port.resolve(administrator.owner, selection, "creation")).toEqual(selection);
  expect((await port.catalog(administrator.owner, true)).runtimes.map(({ id }) => id)).toContain(profile.id);
  await expect(port.resolve(administrator.owner, selection, "bots")).rejects.toMatchObject({
    code: "capabilityUnavailable",
  });
  await expect(port.discover(administrator.owner, selection.runtimeId, "bots")).rejects.toMatchObject({
    code: "capabilityUnavailable",
  });
  const { botEnabled: _botEnabled, ...current } = await registry.require(administrator, profile.id);
  await registry.configure(administrator, { ...current, name: "Renamed ZCode" });
  expect((await registry.require(administrator, profile.id)).botEnabled).toBe(false);
  const other = "second-zcode";
  await registry.configure(administrator, {
    ...current,
    id: other,
    revision: 0,
    name: "Second ZCode",
  });
  expect((await port.catalog(administrator.owner, "bots")).runtimes.map(({ id }) => id)).toContain(other);
  await expect(registry.remove(administrator, other, 0)).rejects.toMatchObject({ code: "conflict" });
  const removed = await registry.remove(administrator, other, 1);
  expect(removed.runtimes.map(({ id }) => id)).not.toContain(other);
  expect(await registry.remove(administrator, other, 1)).toEqual(removed);
  await expect(registry.require(administrator, other)).rejects.toMatchObject({ code: "notFound" });
});

test("ZCode verifies native access before each new or resumed session can run", async () => {
  const { ZCodeHarnessAgent } = await import("../../src/server/harness/adapters/zcode.js");
  const cwd = await temporary();
  const providerConfig = join(cwd, "provider.json");
  const agent = async (settings: object) => {
    await writeFile(providerConfig, JSON.stringify(settings));
    const value = new ZCodeHarnessAgent({
      cwd,
      command: new URL("../support/zcode-stdio-fixture.mjs", import.meta.url).pathname,
      env: { PATH: process.env.PATH, ZCODE_PERSONAL_PROVIDER_CONFIG_FILE: providerConfig },
      providerId: "fixture",
      model: "fixture",
      cleanup: async () => {},
    });
    cleanups.push(() => value.close());
    return value;
  };
  const opened = await agent({});
  expect((await opened.initialize()).capabilities.permissionModes).toEqual(["ask", "full-access"]);
  const session = await opened.create(cwd, { permissionMode: "full-access" });
  const run = async (value: typeof opened, native: typeof session) => {
    let answer = "";
    await value.prompt(
      native,
      { text: "test", attachments: [], model: null, effort: null, operationId: randomUUID() },
      async (event) => {
        if (event.type === "text") answer += event.text;
      },
    );
    return answer;
  };
  expect(await run(opened, session)).toBe("Fixture ZCode yolo active.");
  const resumed = await agent({ projectionMode: "build" });
  expect(await run(resumed, await resumed.load(session.id, cwd, { permissionMode: "full-access" }))).toBe(
    "Fixture ZCode yolo active.",
  );
  const restored = await agent({ resumedMode: "yolo" });
  expect(await run(restored, await restored.load(session.id, cwd))).toBe("Fixture ZCode build active.");
  const unsupported = await agent({ ignoreMode: true });
  await expect(unsupported.load(session.id, cwd, { permissionMode: "full-access" })).rejects.toMatchObject({
    code: "capabilityUnavailable",
  });
  const elevated = await agent({ resumedMode: "yolo", ignoreMode: true });
  await expect(elevated.load(session.id, cwd)).rejects.toMatchObject({ code: "capabilityUnavailable" });
});

describe("Codex Harness adapter lifecycle", () => {
  test("applies the selected native approval and sandbox policies on every resumed turn", async () => {
    const { createCodexHarnessAgent } = await import("../../src/server/harness/adapters/codex.js");
    type Driver = import("../../src/shared/engine/contracts.js").EngineDriver;
    let listener: Parameters<Driver["subscribe"]>[0] | undefined;
    const calls: Array<{ method: string; params: Record<string, unknown> }> = [];
    const driver = {
      subscribe(fn: Parameters<Driver["subscribe"]>[0]) {
        listener = fn;
        return () => {};
      },
      sessions: { resume: async () => ({ id: "native", cwd: "/workspace" }) },
      execute: async (method: string, params: Record<string, unknown>) => {
        calls.push({ method, params });
        if (method === "session.create") return { thread: { id: "native", cwd: "/workspace" } };
        listener!({
          kind: "notification",
          envelope: {
            method: "turn/completed",
            params: { threadId: "native", turn: { id: "turn", status: "completed" } },
          },
        });
        return { turn: { id: "turn", status: "completed" } };
      },
    } as unknown as Driver;
    const agent = createCodexHarnessAgent(driver);
    const turn = {
      text: "hello",
      attachments: [],
      model: null,
      effort: null,
      operationId: randomUUID(),
      visualEvidence: [{ mimeType: "image/png" as const, base64: "AA==" }],
    };
    for (const permissionMode of ["full-access", "ask"] as const) {
      const session = await agent.load("native", "/workspace", { permissionMode });
      await agent.prompt(session, turn, async () => {});
      const input = calls.at(-1)!.params;
      expect(input.input).toEqual([
        { type: "text", text: "hello" },
        { type: "image", url: "data:image/png;base64,AA==" },
      ]);
      expect(input.approvalPolicy).toBe(permissionMode === "full-access" ? "never" : "on-request");
      expect(input.sandboxPolicy).toEqual(
        permissionMode === "full-access"
          ? { type: "dangerFullAccess" }
          : {
              type: "workspaceWrite",
              writableRoots: ["/workspace"],
              networkAccess: false,
              excludeTmpdirEnvVar: false,
              excludeSlashTmp: false,
            },
      );
    }
    const previous = calls.length;
    const session = await agent.load("native", "/workspace");
    await expect(
      agent.prompt(
        session,
        {
          ...turn,
          beforeDispatch: async () => {
            throw new HarnessPromptError("conflict", false, 409);
          },
        },
        async () => {},
      ),
    ).rejects.toMatchObject({ code: "conflict", dispatched: false });
    expect(calls.length).toBe(previous);
    await expect(agent.load("native", "/workspace", { permissionMode: "always-approve" })).rejects.toMatchObject({
      code: "capabilityUnavailable",
    });
    await agent.close();
  });
  test("retains a verified terminal event when the dispatch acknowledgement is lost", async () => {
    const { createCodexHarnessAgent } = await import("../../src/server/harness/adapters/codex.js");
    type Driver = import("../../src/shared/engine/contracts.js").EngineDriver;
    let listener: Parameters<Driver["subscribe"]>[0] | undefined;
    const calls: string[] = [],
      deltas: string[] = [];
    const driver = {
      subscribe(fn: Parameters<Driver["subscribe"]>[0]) {
        listener = fn;
        return () => {};
      },
      sessions: { resume: async () => ({ id: "native", cwd: "/workspace" }) },
      execute: async (method: string) => {
        calls.push(method);
        listener!({
          kind: "notification",
          envelope: { method: "item/agentMessage/delta", params: { threadId: "native", delta: "Confirmed reply" } },
        });
        listener!({
          kind: "notification",
          envelope: {
            method: "turn/completed",
            params: { threadId: "native", turn: { id: "turn", status: "completed" } },
          },
        });
        await Promise.resolve();
        throw Error("Dispatch acknowledgement lost");
      },
    } as unknown as Driver;
    const agent = createCodexHarnessAgent(driver),
      session = await agent.load("native", "/workspace");
    const result = await agent.prompt(
      session,
      { text: "Hello", attachments: [], model: null, effort: null, operationId: randomUUID() },
      async (event) => {
        if (event.type === "text") deltas.push(event.text);
      },
    );
    expect(result.stopReason).toBe("complete");
    expect(deltas).toEqual(["Confirmed reply"]);
    expect(calls).toEqual(["input.start"]);
    await agent.close();
  });
});

test("Qwen ACP usage persists once per model request, ignores replay and prefers a terminal turn total", async () => {
  const directory = await temporary();
  const settingsFile = join(directory, "provider.json");
  await writeFile(
    settingsFile,
    JSON.stringify({
      usageFixture: true,
      modelProviders: { openai: [{ id: "qwen4-local", envKey: "QWEN_CODE_API_KEY" }] },
    }),
    { mode: 0o600 },
  );
  const { qwenCodeProfiles } = await import("../../src/server/harness/qwen-code-profile.js");
  const metadata = new SQLiteHarnessMetadata(join(directory, "qwen-usage.sqlite"));
  const registry = new HarnessRegistry(
    metadata,
    qwenCodeProfiles(directory, {
      PATH: process.env.PATH,
      PANDA_FORCE_QWEN_CODE_HARNESS_PROFILES: JSON.stringify([
        {
          id: "qwen-usage",
          name: "Qwen usage fixture",
          command: join(import.meta.dir, "../support/qwen-acp-fixture.mjs"),
          settingsFile,
        },
      ]),
    }),
  );
  await registry.initialize();
  const conversations = new HarnessConversations({
    metadata,
    history: new JsonlHarnessHistory(join(directory, "history")),
    registry,
    workspace: async () => directory,
    authorize: async () => {},
    attachments: async () => [],
  });
  cleanups.push(async () => {
    await conversations.close();
    await metadata.close();
  });
  const id = (await conversations.create(administrator, { runtimeId: "qwen-usage" })).conversation.id;
  const submit = async (text: string) => {
    const run = await conversations.submit(administrator, id, { requestId: randomUUID(), text });
    await eventually(async () => {
      const s = await conversations.snapshot(administrator, id);
      return s.run?.id === run.runId && s.run?.status === "complete";
    });
    return conversations.snapshot(administrator, id);
  };
  const first = await submit("Measure multiple model requests");
  expect(first.tokenUsage?.total).toEqual({
    inputTokens: 300,
    outputTokens: 30,
    totalTokens: 330,
    cachedInputTokens: 15,
    reasoningOutputTokens: 6,
  });
  expect(first.messages.filter((message) => message.role === "assistant").map((message) => message.text)).toEqual([
    "Qwen reply",
  ]);
  const second = await submit("Terminal receipt");
  expect(second.tokenUsage?.total).toEqual({
    inputTokens: 600,
    outputTokens: 60,
    totalTokens: 660,
    cachedInputTokens: 30,
    reasoningOutputTokens: 12,
  });
  const third = await submit("No measured usage");
  expect(third.tokenUsage?.total).toEqual(second.tokenUsage?.total);
}, 20000);

test("Qwen Code native ACP profile isolates settings, discovers image and reasoning, and resumes", async () => {
  const directory = await temporary();
  const settingsFile = join(directory, "provider.json");
  const settings = {
    permissionFixture: true,
    modelProviders: { openai: [{ id: "qwen4-local", envKey: "QWEN_CODE_API_KEY" }] },
  };
  await writeFile(settingsFile, JSON.stringify(settings), { mode: 0o600 });
  const { harnessProfiles } = await import("../../src/server/harness/profiles.js");
  const profiles = harnessProfiles(directory, {} as Parameters<typeof harnessProfiles>[1], {
    PATH: process.env.PATH,
    PANDA_FORCE_QWEN_CODE_HARNESS_PROFILES: JSON.stringify([
      {
        id: "qwen-local",
        name: "Qwen Local",
        command: join(import.meta.dir, "../support/qwen-acp-fixture.mjs"),
        settingsFile,
      },
    ]),
  });
  const metadata = new SQLiteHarnessMetadata(join(directory, "qwen.sqlite"));
  cleanups.push(async () => metadata.close());
  const registry = new HarnessRegistry(metadata, profiles);
  await registry.initialize();
  expect(registry.supportsApplication("qwen-local")).toBe(false);
  expect((await registry.catalog({ owner: "member", administrator: false })).runtimes).toEqual([]);
  const image = join(directory, "fixture.png");
  await writeFile(image, Buffer.from("image fixture"));
  const first = await registry.agent(administrator, "qwen-local", "scope-one", directory);
  let sessionId: string;
  try {
    expect((await first.agent.initialize()).capabilities.imageInput).toBe(true);
    const session = await first.agent.create(directory, { permissionMode: "ask", discoverModels: true });
    sessionId = session.id;
    expect(session.info?.models[0]?.id).toBe("qwen4-local(openai)");
    expect(session.info?.models[0]?.efforts.map(({ id }) => id)).toEqual(["none", "low", "high"]);
    expect(session.info?.capabilities.permissionModes).toEqual(["ask", "accept-edits", "plan", "full-access"]);
    const events: HarnessAgentEvent[] = [];
    const result = await first.agent.prompt(
      session,
      {
        text: "Describe this image",
        attachments: [
          { id: "image", name: "fixture.png", path: image, mimeType: "image/png", kind: "image", bytes: 13 },
        ],
        model: "qwen4-local(openai)",
        effort: "high",
        operationId: "fixture",
      },
      async (event) => {
        events.push(event);
      },
    );
    expect(result.stopReason).toBe("complete");
    const thought = events.find((event) => event.type === "progress" && event.activity.kind === "reasoning");
    expect(thought).toMatchObject({
      type: "progress",
      activity: { kind: "reasoning" },
      status: "running",
      delta: "Model reasoning fixture",
    });
    expect(events).toContainEqual({
      type: "progress",
      id: thought && "id" in thought ? thought.id : undefined,
      activity: { kind: "reasoning" },
      status: "complete",
    });
    expect(events).toContainEqual({ type: "text", text: "Image received" });
  } finally {
    await first.agent.close();
  }
  const planner = await registry.agent(administrator, "qwen-local", "scope-one", directory);
  try {
    const session = await planner.agent.load(sessionId!, directory, { permissionMode: "plan" });
    expect(session.id).toBe(sessionId!);
  } finally {
    await planner.agent.close();
  }
  const second = await registry.agent(administrator, "qwen-local", "scope-one", directory);
  try {
    const session = await second.agent.load(sessionId!, directory, { permissionMode: "full-access" });
    expect(session.id).toBe(sessionId!);
    const events: HarnessAgentEvent[] = [];
    const result = await second.agent.prompt(
      session,
      { text: "Report fixture mode", attachments: [], model: null, effort: "low", operationId: "fixture-full" },
      async (event) => {
        events.push(event);
      },
    );
    expect(result.stopReason).toBe("complete");
    expect(events).toContainEqual({ type: "text", text: "Qwen mode: yolo" });
  } finally {
    await second.agent.close();
  }
  const third = await registry.agent(administrator, "qwen-local", "scope-one", directory);
  try {
    const session = await third.agent.load(sessionId!, directory, { permissionMode: "ask" });
    const events: HarnessAgentEvent[] = [];
    await third.agent.prompt(
      session,
      { text: "Report restored fixture mode", attachments: [], model: null, effort: "low", operationId: "fixture-ask" },
      async (event) => {
        events.push(event);
      },
    );
    expect(events).toContainEqual({ type: "text", text: "Qwen mode: default" });
  } finally {
    await third.agent.close();
  }
  await writeFile(settingsFile, JSON.stringify({ ...settings, hideFullAccess: true }), { mode: 0o600 });
  const restricted = await registry.agent(administrator, "qwen-local", "scope-restricted", directory);
  try {
    await expect(restricted.agent.create(directory, { permissionMode: "full-access" })).rejects.toMatchObject({
      code: "capabilityUnavailable",
    });
  } finally {
    await restricted.agent.close();
  }
});

test("ACP pull steering accepts only a matching native drain write, and fences duplicate, cancelled and stale callbacks", async () => {
  const { AcpQueuedSteering } = await import("../../src/server/harness/adapters/acp-queued-steering.js");
  const calls: string[] = [];
  const queue = new AcpQueuedSteering(
    {
      supports: () => true,
      signalMethod: "fixture/signal",
      drainMethod: "fixture/drain",
      accepts: (content) => content.every((block) => block.type === "text"),
      matchesDrain: (id, params) => params.sessionId === id && !params.promptId,
      reply: (content) => ({ items: content ? [{ content }] : [] }),
    },
    {
      request: async (method) => {
        calls.push(method);
        return {};
      },
    },
    () => {},
  );
  const content = [{ type: "text", text: "Correct the original answer" }];
  queue.begin("native");
  let accepted = false;
  const delivery = queue.send("native", content).then(() => {
    accepted = true;
  });
  await Promise.resolve();
  expect(calls).toEqual(["fixture/signal"]);
  expect(accepted).toBe(false);
  expect(queue.ready()).toBe(false);
  expect(queue.drain({ sessionId: "other" }).resolve()).toEqual({ items: [] });
  expect(queue.drain({ sessionId: "native", promptId: "background" }).resolve()).toEqual({ items: [] });
  const first = queue.drain({ sessionId: "native" });
  const duplicate = queue.drain({ sessionId: "native" });
  expect(first.resolve()).toEqual({ items: [{ content }] });
  expect(duplicate.resolve()).toEqual({ items: [] });
  expect(accepted).toBe(false);
  first.written?.();
  await delivery;
  expect(accepted).toBe(true);
  expect(queue.ready()).toBe(true);
  expect(queue.drain({ sessionId: "native" }).resolve()).toEqual({ items: [] });

  queue.update({ sessionUpdate: "tool_call", toolCallId: "tool", status: "in_progress" });
  const pending = queue.send("native", content);
  void pending.catch(() => {});
  expect(calls).toEqual(["fixture/signal"]); // The active tool is not interrupted.
  const stale = queue.drain({ sessionId: "native" });
  queue.finish();
  await expect(pending).rejects.toMatchObject({ code: "busy", dispatched: false });
  queue.begin("native");
  const next = queue.send("native", content);
  void next.catch(() => {});
  expect(stale.resolve()).toEqual({ items: [] });
  stale.written?.();
  const ambiguous = queue.drain({ sessionId: "native" });
  expect(ambiguous.resolve()).toEqual({ items: [{ content }] });
  queue.finish(); // Delivery had begun but the write had not been confirmed.
  await expect(next).rejects.toMatchObject({ code: "deliveryUncertain", dispatched: true });
  ambiguous.written?.();
  expect(queue.ready()).toBe(false);

  queue.begin("native");
  await expect(queue.send("native", [{ type: "resource_link", uri: "file:///fixture" }])).rejects.toMatchObject({
    code: "capabilityUnavailable",
    dispatched: false,
  });
  const failed = queue.send("native", content);
  void failed.catch(() => {});
  const reply = queue.drain({ sessionId: "native" });
  expect(reply.resolve()).toEqual({ items: [{ content }] });
  reply.failed?.();
  await expect(failed).rejects.toMatchObject({ code: "deliveryUncertain", dispatched: true });
  queue.finish();
});

test("Qwen ACP steering uses the shared conversation receipt and original run, never a second prompt", async () => {
  const directory = await temporary();
  const settingsFile = join(directory, "provider.json");
  await writeFile(
    settingsFile,
    JSON.stringify({
      steeringFixture: true,
      modelProviders: { openai: [{ id: "qwen-local", envKey: "QWEN_CODE_API_KEY" }] },
    }),
    { mode: 0o600 },
  );
  const { qwenCodeProfiles } = await import("../../src/server/harness/qwen-code-profile.js");
  const metadata = new SQLiteHarnessMetadata(join(directory, "qwen-steering.sqlite"));
  const registry = new HarnessRegistry(
    metadata,
    qwenCodeProfiles(directory, {
      PATH: process.env.PATH,
      PANDA_FORCE_QWEN_CODE_HARNESS_PROFILES: JSON.stringify([
        {
          id: "qwen-steer",
          name: "Qwen steering fixture",
          command: join(import.meta.dir, "../support/qwen-acp-fixture.mjs"),
          settingsFile,
        },
      ]),
    }),
  );
  await registry.initialize();
  const conversations = new HarnessConversations({
    metadata,
    history: new JsonlHarnessHistory(join(directory, "history")),
    registry,
    workspace: async () => directory,
    authorize: async () => {},
    attachments: async () => [],
  });
  cleanups.push(async () => {
    await conversations.close();
    await metadata.close();
  });
  const id = (await conversations.create(administrator, { runtimeId: "qwen-steer" })).conversation.id;
  const started = await conversations.submit(administrator, id, { requestId: randomUUID(), text: "Original question" });
  await eventually(async () => (await conversations.snapshot(administrator, id)).canSteer === true);
  const command = { requestId: randomUUID(), expectedTurnId: started.runId, text: "Additional context" };
  expect(await conversations.steer(administrator, id, command)).toMatchObject({ runId: started.runId, replay: false });
  await eventually(async () => (await conversations.snapshot(administrator, id)).run?.status === "complete");
  expect(await conversations.steer(administrator, id, command)).toMatchObject({ replay: true });
  const snapshot = await conversations.snapshot(administrator, id);
  expect(Boolean(snapshot.canSteer)).toBe(false);
  expect(snapshot.messages.filter((message) => message.steered)).toHaveLength(1);
  expect(snapshot.messages.find((message) => message.steered)).toMatchObject({
    text: command.text,
    runId: started.runId,
  });
  expect(snapshot.messages.filter((message) => message.role === "assistant").map((message) => message.text)).toEqual([
    "Applied: Additional context",
  ]);
}, 20000);

test("model policies are exact and cannot override native input restrictions", async () => {
  const { parseModelPolicies, modelPolicy, describeModels } =
    await import("../../src/server/harness/model-capabilities.js");
  const rules = parseModelPolicies('{"antigravity:gemini-4-neon":{"imageInput":false,"tools":false}}');
  expect(modelPolicy("antigravity", "gemini-4-neon", rules)).toMatchObject({ imageInput: false, tools: false });
  expect(modelPolicy("antigravity", "gemini-4-neon-other", rules)).toEqual({});
  expect(modelPolicy("custom", "gemini-4-neon", rules)).toEqual({});
  expect(() => parseModelPolicies('{"antigravity:demo":{"text":"yes"}}')).toThrow();
  expect(describeModels("codex", [{ id: "gpt-5.4", name: "GPT", efforts: [], imageInput: false }])[0]?.imageInput).toBe(
    false,
  );
});

test("Antigravity MCP permissions accept only matching leased names for both ACP formats", async () => {
  const { allowsAntigravityTool: allows } = await import("../../src/server/harness/adapters/antigravity.js");
  const args = { ServerName: "panda", ToolName: "sample", Arguments: {} };
  const tool = { kind: "execute", name: "call_mcp_tool", title: "MCP Tool sample", args, rawInput: args };
  expect(allows(tool, "panda", ["sample"])).toBe(true);
  expect(allows({ ...tool, args: { ...args, ServerName: "other" } }, "panda", ["sample"])).toBe(false);
  expect(allows({ ...tool, name: "run_command" }, "panda", ["sample"])).toBe(false);
  expect(allows(tool, "panda", [])).toBe(false);
  expect(allows({ kind: "other", name: "mcp_panda_sample", title: "Run mcp_panda_sample" }, "panda", ["sample"])).toBe(
    true,
  );
});

test("ACP tool kinds survive title-free status updates and replay without exposing raw input", async () => {
  const { AcpTurnEvents } = await import("../../src/server/harness/adapters/acp.js");
  const { harnessPresentation } = await import("../../src/shared/harness/presentation.js");
  const { summarizeActivity } = await import("../../src/shared/engine/codex-activity.js");
  const events = new AcpTurnEvents();
  const f = await fixture({
    reply: async (emit) => {
      for (const kind of ["read", "search", "execute", "edit", "other"]) {
        await events.update(
          {
            sessionUpdate: "tool_call",
            toolCallId: kind,
            kind,
            title: "Visible title",
            rawInput: { command: "hidden-input" },
            status: "in_progress",
          },
          emit,
        );
        await events.update({ sessionUpdate: "tool_call_update", toolCallId: kind, status: "completed" }, emit);
      }
      await emit({ type: "text", text: "Done" });
    },
  });
  const id = (await f.conversations.create(administrator, {})).conversation.id;
  const snapshot = () => f.conversations.snapshot(administrator, id);
  await f.conversations.submit(administrator, id, { requestId: randomUUID(), text: "Show tools" });
  await eventually(async () => (await snapshot()).run?.status === "complete");
  const items = harnessPresentation(await snapshot()).turns[0]!.items.filter((item) => item.type === "mcpToolCall");
  expect(JSON.stringify(items)).not.toContain("hidden-input");
  expect(items.map((item) => summarizeActivity(item).labelKey)).toEqual([
    "common.read",
    "common.searched",
    "common.ranCommand",
    "common.editedFiles",
    "sessions.completed",
  ]);
  expect(items.map((item) => summarizeActivity({ ...item, status: "inProgress" }).labelKey)).toEqual([
    "common.reading",
    "common.searching",
    "common.runningCommand",
    "common.editingFiles",
    "common.working",
  ]);
});

test("standard plans, tool snapshots and public message boundaries survive streaming and replay", async () => {
  const { AcpTurnEvents } = await import("../../src/server/harness/adapters/acp.js");
  const { CodexProgress } = await import("../../src/server/harness/adapters/codex-progress.js");
  const { harnessPresentation } = await import("../../src/shared/harness/presentation.js");
  const acp = new AcpTurnEvents();
  const started = Promise.withResolvers<(event: HarnessAgentEvent) => Promise<void>>();
  const end = Promise.withResolvers<void>();
  const f = await fixture({
    reply: async (emit) => {
      started.resolve(emit);
      await end.promise;
    },
  });
  const id = (await f.conversations.create(administrator, {})).conversation.id;
  const snapshot = () => f.conversations.snapshot(administrator, id);
  await f.conversations.submit(administrator, id, { requestId: randomUUID(), text: "Audit" });
  const emit = await started.promise;
  const send = (messageId: string, text: string) =>
    acp.update({ sessionUpdate: "agent_message_chunk", messageId, content: { type: "text", text } }, emit);
  let liveId: string | undefined;
  try {
    await acp.update({ sessionUpdate: "plan", entries: [{ content: "Audit", status: "in_progress" }] }, emit);
    await send("step-62", "Start");
    await send("step-62", " here");
    await acp.update(
      { sessionUpdate: "tool_call", toolCallId: "file", kind: "read", title: "Read", status: "completed" },
      emit,
    );
    const live = harnessPresentation(await snapshot()).turns[0]!.items.find((x) => x.type === "agentMessage");
    expect(live).toMatchObject({ text: "Start here", phase: "commentary" });
    liveId = live!.id;
    await send("step-69", "Next");
    await send("step-71", "Done checking");
    for (const status of ["in_progress", "done"]) {
      await acp.update(
        {
          sessionUpdate: "tool_call",
          toolCallId: status,
          name: "update_steps",
          rawInput: { steps: [{ title: "Audit", status, extra: "private-field" }], other: "private-field" },
        },
        emit,
      );
      await acp.update({ sessionUpdate: "tool_call_update", toolCallId: status, status: "completed" }, emit);
    }
    await send("step-95", "Final");
    await send("step-95", " only");
  } finally {
    end.resolve();
  }
  await eventually(async () => (await snapshot()).run?.status === "complete");
  const value = await snapshot();
  const items = harnessPresentation(value).turns[0]!.items.filter((item) => item.type !== "reasoning");
  expect(items.map((item) => item.type)).toEqual([
    "userMessage",
    "plan",
    "agentMessage",
    "mcpToolCall",
    "agentMessage",
    "agentMessage",
    "plan",
    "agentMessage",
  ]);
  expect(items[2]?.id).toBe(liveId);
  expect(items.filter((item) => item.type === "agentMessage").map((item) => [item.phase, item.text])).toEqual([
    ["commentary", "Start here"],
    ["commentary", "Next"],
    ["commentary", "Done checking"],
    ["final_answer", "Final only"],
  ]);
  expect(value.messages.filter((m) => m.role === "assistant").map((m) => m.text)).toEqual(["Final only"]);
  expect(JSON.stringify(value)).not.toContain("private-field");
  expect(JSON.stringify(value)).not.toContain("step-95");
  expect(
    new CodexProgress().read("turn/plan/updated", { plan: [{ step: "Audit", status: "completed" }] }),
  ).toMatchObject({ type: "progress", activity: { kind: "plan", steps: items[6]?.plan } });
});

for (const transport of ["http", "acp"]) {
  test("Antigravity conversation reads current turn memory via " + transport, async () => {
    const directory = await temporary();
    for (const name of ["signed-in", "memory-session", "memory-" + transport])
      await writeFile(join(directory, name), "");
    const agent = new AntigravityHarnessAgent({
      command: join(import.meta.dir, "../support/antigravity-acp-fixture.mjs"),
      cwd: directory,
      env: { HOME: directory, PATH: process.env.PATH },
    });
    const bridge = new TurnMemoryBridge(() => false);
    cleanups.push(
      () => bridge.close(),
      () => agent.close(),
    );
    const session = await agent.create(directory, { memoryTools: bridge });
    expect(session.memoryChannel).toBe(transport);
    let reads = 0;
    bridge.activate(session.id, "run", async (q) => q + " " + ++reads);
    for (let index = 1; index <= 2; index++) {
      const received: string[] = [];
      await agent.prompt(
        session,
        { text: "memory-session", attachments: [], model: null, effort: null, operationId: String(index) },
        async (event) => {
          if (event.type === "text") received.push(event.text);
        },
      );
      expect(received.join("")).toBe("atlas " + index);
    }
  });
}
test("a memory request cannot select another project or reuse an expired bridge", async () => {
  const lookup = async () => "private";
  for (const args of [
    { query: "a", projectId: "other" },
    { query: "a", view: "get" },
    { query: "a", view: "write" },
    { query: " " },
  ])
    expect(() => callMemoryTool(lookup, args)).toThrow();
  const bridge = new TurnMemoryBridge(() => false);
  const request = { method: "tools/call", params: { name: "panda_memory_search", arguments: { query: "atlas" } } };
  expect(await bridge.message(request)).toMatchObject({ result: { isError: true } });
  bridge.activate("a", "b", lookup);
  expect(await bridge.message(request)).toMatchObject({ result: { content: [{ text: "private" }] } });
  await bridge.close();
  await expect(bridge.message(request)).rejects.toThrow();
});
test("host fallback consumes only the current nonce, accounts for both prompts and keeps replies streamed", async () => {
  const prompts: HarnessPrompt[] = [];
  const events: HarnessAgentEvent[] = [];
  const agent: HarnessAgent = {
    initialize: async () => info,
    create: async (cwd) => ({ cwd, id: "s" }),
    load: async (id, cwd) => ({ id, cwd }),
    cancel: async () => {},
    respondPermission: async () => {},
    close: async () => {},
    prompt: async (session, input, emit) => {
      prompts.push(input);
      for (const text of input.continuation ? ["reply", " done"] : ["PF", "MEM_turn:", '{"query":"atlas"}'])
        await emit({ type: "text", text });
      return { stopReason: "complete", usage: { totalTokens: 10 } };
    },
  };
  const result = await promptWithMemory(
    agent,
    [
      { id: "s", cwd: "/" },
      {
        operationId: "one",
        text: "question",
        attachments: [],
        model: null,
        effort: null,
        memoryLookup: async (q) => q + " evidence",
      },
      async (e) => {
        events.push(e);
      },
    ],
    "PFMEM_turn:",
    () => false,
  );
  expect(result.usage?.totalTokens).toBe(20);
  expect(prompts[1]?.text).toContain("atlas evidence");
  expect(prompts[1]?.operationId).not.toBe("one");
  expect(events.map((e) => (e.type === "text" ? e.text : e.type))).toEqual(["tool", "tool", "reply", " done"]);
});
test("a scoped host lookup resumes the same session and registers evidence even when initial recall misses", async () => {
  let marker = "";
  const { conversations, memory, prompts, settleMemory, sessionMemory } = await fixture({
    memory: true,
    beforeDispatch: async (input) => {
      marker = input.text.match(/PFMEM_[a-f0-9-]+:/)?.[0] ?? "";
    },
    reply: async (emit) => {
      await emit({
        type: "text",
        text:
          marker && prompts.at(-1)?.text.includes("host lookup") ? marker + '{"query":"release cache ttl"}' : "done",
      });
    },
  });
  const projectId = "atlas";
  await memory.policies.configure(administrator.owner, projectId, {
    revision: 0,
    write: true,
    recall: true,
    model: memoryFixturePolicy,
  });
  const send = async (runtimeId: string, text: string) => {
    const {
      conversation: { id },
    } = await conversations.create(administrator, { runtimeId, projectId });
    await conversations.submit(administrator, id, { requestId: randomUUID(), text });
    await eventually(async () => (await conversations.snapshot(administrator, id)).run?.status === "complete");
    await settleMemory();
    return id;
  };
  await send("codex", "Project convention [release]: cache ttl = 24 hours");
  await eventually(async () => (await memory.catalog(administrator.owner, projectId)).length === 1);
  const id = await send("grok-build", "host lookup");
  expect(prompts.at(-2)?.text).toContain("# PandaForce memory");
  expect(prompts.at(-2)?.text).not.toContain("24 hours");
  expect(prompts.at(-1)?.session).toBe(prompts.at(-2)?.session);
  expect(prompts.at(-1)?.text).toContain("24 hours");
  expect((await sessionMemory.details(administrator, id)).recalls).toMatchObject([{ status: "sent" }]);
});

test("memory views preserve core matches without exposing details in the topic index or other IDs", () => {
  const record = {
    id: "release",
    title: "Procedure",
    key: "ttl",
    core: true,
    state: "active" as const,
    scope: "project",
    value: "24 hours",
    version: "1",
    sources: [{ conversationId: "a", messageId: "b" }],
  };
  const view = (name: string, id?: string) => JSON.parse(memoryResults([record], name, id).text).evidence;
  expect(view("search")[0].value).toBe("24 hours");
  expect(view("get", "other")).toEqual([]);
  expect(view("get", "release")[0].value).toBe("24 hours");
  expect(view("related", "release")).toEqual([]);
  expect(view("sources", "release")[0].sources).toEqual(record.sources);
  expect(view("sources", "release")[0].value).toBeUndefined();
  expect(view("topics")[0].value).toBeUndefined();
});
