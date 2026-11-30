import { expect, test } from "bun:test";
import { cliCommandAnnotations, CLI_COMMANDS } from "../../src/shared/cli/commands.js";
import { CLI_LOCAL_COMMANDS } from "../../src/shared/cli/local-commands.js";
import { executeCliCommand } from "../../src/server/cli/commands.js";
import { cliDiscoveryCommands } from "../../src/server/cli/integration/discovery.js";
import type { CliGrant } from "../../src/shared/cli/contracts.js";

const signal = new AbortController().signal;
const grant: CliGrant = {
  owner: "registered-owner",
  clientId: "registered-client",
  keyId: "registered-key",
  capabilities: ["content:read", "memory:organize", "workspace:read"],
  projects: ["personal", "first", "revoked"],
  expiresAt: Number.MAX_SAFE_INTEGER,
};
const projects = ["first", "revoked", "other"].map((id) => ({
  id,
  name: id,
  code: id,
  workspace: { path: "/private/fixture", state: "ready" as const },
}));

test("discovery intersects the current role with the key's fixed grants and omits native paths", async () => {
  const application = cliDiscoveryCommands({
    version: "fixture",
    ready: async () => true,
    requireOwner: async () => {},
    projects: async () => projects,
    project: async (project) => projects.find(({ id }) => id === project)!,
    projectRoles: async (_owner, visible) =>
      visible.filter(({ id }) => id !== "revoked").map(({ id }) => ({ id, role: "reader" })),
    runtimes: async () => {
      throw new Error("The missing runtime grant must be rejected before discovery");
    },
    mediaConfigured: false,
    transfersConfigured: true,
  });
  const commands = {
    application,
    execute: async () => {
      throw new Error("The application command must not reach the legacy provider");
    },
  };
  const invoke = (command: string, args: Record<string, unknown> = {}) =>
    executeCliCommand(grant, { schema: 1, command, args }, commands, signal);

  expect(await invoke("projects.list")).toEqual({
    projects: [{ id: "first", name: "first", code: "first", role: "reader" }],
    nextOffset: null,
    personal: true,
  });
  expect(await invoke("projects.read", { project: "first" })).toMatchObject({
    project: { id: "first", role: "reader" },
  });
  expect(JSON.stringify(await invoke("projects.read", { project: "first" }))).not.toContain("/private/");
  await expect(invoke("projects.read", { project: "other" })).rejects.toMatchObject({ code: "forbidden" });
  await expect(invoke("projects.read", { project: "revoked" })).rejects.toMatchObject({ code: "notFound" });
  await expect(invoke("system.capabilities", { project: "other" })).rejects.toMatchObject({ code: "forbidden" });
  await expect(invoke("system.runtimes.list")).rejects.toMatchObject({ code: "forbidden" });
  const discovery = (await invoke("system.capabilities", { project: "personal" })) as {
    commands: Array<{ id: string; available: boolean; effect: string }>;
  };
  expect(discovery.commands.find(({ id }) => id === "workspace.files.download")).toMatchObject({
    available: false,
    reason: "scopeUnavailable",
  });
  expect(discovery.commands.find(({ id }) => id === "documents.list")).toMatchObject({ available: true });
  expect(discovery.commands.find(({ id }) => id === "memory.organize")).toMatchObject({
    available: false,
    effect: "write",
  });
});

test("MCP records memory organization as a write and public help lists standalone commands", () => {
  const organize = CLI_COMMANDS.find(({ id }) => id === "memory.organize")!;
  expect(cliCommandAnnotations(organize)).toMatchObject({ readOnlyHint: false, idempotentHint: true });
  expect(CLI_LOCAL_COMMANDS.map(([command]) => command).join(" ")).not.toMatch(
    /memory (context|submit)|creation callback/,
  );
});
