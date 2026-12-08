import { stat } from "node:fs/promises";
import { homedir } from "node:os";
import type { EngineDriver } from "../../shared/engine/contracts.js";
import { HarnessError } from "../../shared/harness/contracts.js";
import { resolveAppServerConnection } from "../bridge/app-server-connection.js";
import { createCodexApplicationEngine } from "../engines/application-tools/codex.js";
import { createCodexDriver } from "../engines/codex.js";
import { AntigravityHarnessAgent } from "./adapters/antigravity.js";
import { CodexHarnessAgent } from "./adapters/codex.js";
import { GrokHarnessAgent } from "./adapters/grok.js";
import { QwenCodeHarnessAgent } from "./adapters/qwen-code.js";
import { qwenCodeProfiles } from "./qwen-code-profile.js";
import { ZCodeHarnessAgent } from "./adapters/zcode.js";
import { managedCodexFactory } from "./codex-profile.js";
import { grokProfiles } from "./grok-profile.js";
import { minimaxAgent, minimaxProfiles } from "./minimax-profile.js";
import { claudeAgent, nativeAcpProfiles } from "./native-acp-profiles.js";
import { operatorSocketPath, profileEntries, profileIdentity } from "./profile-configuration.js";
import type { HarnessProfile } from "./registry.js";
import { zcodeProfiles, zcodeSelection } from "./zcode-profile.js";
import type { HarnessModelConnections } from "./model-connections.js";
import { connectedQwenProfile } from "./connected-qwen-profile.js";
import { connectedCodexProfile } from "./connected-codex-profile.js";
import { installedHarnessType } from "../plugins/harness-types.js";

function codexSocketFactory(
  socketPath: string,
  sharedSocket: string | undefined,
  managed: HarnessProfile["factory"],
): HarnessProfile["factory"] {
  return {
    create: async (runtime, scope) => {
      const { cwd, persistentConversation } = scope;
      if (persistentConversation && sharedSocket && !scope.sharedCodex) {
        const [selected, shared] = await Promise.all([stat(socketPath), stat(sharedSocket)]);
        if (selected.dev === shared.dev && selected.ino === shared.ino) return managed.create(runtime, scope);
      }
      let shuttingDown = false;
      const isolated = createCodexDriver({
        connection: { mode: "shared", socketPath },
        defaultCwd: cwd,
        version: "1",
        isShuttingDown: () => shuttingDown,
      });
      return new CodexHarnessAgent(
        isolated,
        () => {
          shuttingDown = true;
          isolated.cancelRestart();
          isolated.stop();
        },
        persistentConversation,
      );
    },
  };
}

function codexSocketApplication(socketPath: string): NonNullable<HarnessProfile["applicationEngine"]> {
  return (selection, directory, purpose) =>
    createCodexApplicationEngine({
      connection: { mode: "shared", socketPath },
      scratchDirectory: directory,
      version: "1",
      model: selection.model,
      effort: selection.effort,
      purpose,
    });
}

/** Only this operator configuration can grant executables and account sources, never browser or document input. */
export function harnessProfiles(
  stateRoot: string,
  driver: EngineDriver,
  env: NodeJS.ProcessEnv = process.env,
  modelConnections?: HarnessModelConnections,
): HarnessProfile[] {
  const managedCodex = managedCodexFactory(stateRoot, driver, env);
  const connection = resolveAppServerConnection(env, env.HOME || homedir());
  const sharedSocket = connection.mode === "shared" ? connection.socketPath : undefined;
  const profiles: HarnessProfile[] = [
    {
      id: "codex",
      name: installedHarnessType("codex").name,
      kind: "codex",
      deployment: "local",
      connectionSource: sharedSocket ? "host" : "process",
      applicationScopes: ["project-memory"],
      factory: {
        create(runtime, scope) {
          if (!scope.sharedCodex) return managedCodex.create(runtime, scope);
          if (!sharedSocket) throw new HarnessError("unavailable", 503);
          return codexSocketFactory(sharedSocket, sharedSocket, managedCodex).create(runtime, scope);
        },
      },
    },
  ];
  for (const profile of profileEntries(env.PANDA_FORCE_CODEX_HARNESS_PROFILES)) {
    const socketPath = operatorSocketPath(profile.socketPath);
    profiles.push({
      ...profileIdentity(profile),
      kind: "codex",
      deployment: "local",
      connectionSource: "host",
      conversationOnly: true,
      applicationScopes: ["bots", "creation", "project-memory"],
      applicationEngine: codexSocketApplication(socketPath),
      factory: codexSocketFactory(socketPath, sharedSocket, managedCodex),
    });
  }
  profiles.push(
    ...zcodeProfiles(stateRoot, env),
    ...nativeAcpProfiles(env),
    ...minimaxProfiles(env),
    ...qwenCodeProfiles(stateRoot, env),
  );
  for (const profile of profileEntries(env.PANDA_FORCE_HOST_HARNESS_PROFILES)) {
    const { kind } = profile;
    const socketPath = operatorSocketPath(profile.socketPath);
    let factory: HarnessProfile["factory"];
    switch (kind) {
      case "codex":
        factory = codexSocketFactory(socketPath, sharedSocket, managedCodex);
        break;
      case "grok-build":
        factory = { create: async (_runtime, { cwd }) => new GrokHarnessAgent({ socketPath, cwd }) };
        break;
      case "antigravity":
        factory = {
          create: async (_runtime, { cwd, permissionMode }) =>
            new AntigravityHarnessAgent({ socketPath, cwd }, permissionMode),
        };
        break;
      case "claude-code":
        factory = { create: async (_runtime, { cwd, application }) => claudeAgent({ socketPath, cwd }, application) };
        break;
      case "qwen-code":
        factory = { create: async (_runtime, { cwd }) => new QwenCodeHarnessAgent({ socketPath, cwd }) };
        break;
      case "minimax-code":
        factory = { create: async (_runtime, { cwd }) => minimaxAgent({ socketPath, cwd }) };
        break;
      case "zcode": {
        const selection = zcodeSelection(profile);
        factory = {
          create: async (_runtime, { cwd }) => new ZCodeHarnessAgent({ socketPath, cwd, ...selection }),
        };
        break;
      }
      default:
        throw new HarnessError("invalidInput");
    }
    profiles.push({
      ...profileIdentity(profile),
      kind,
      deployment: "local",
      conversationOnly: true,
      hostSocket: true,
      ...(kind === "codex"
        ? {
            applicationScopes: ["bots", "creation", "project-memory"],
            applicationEngine: codexSocketApplication(socketPath),
          }
        : {}),
      ...(kind === "claude-code"
        ? { applicationScopes: ["bots", "creation", "project-memory"], isolatedApplicationWorkspace: true }
        : {}),
      factory,
    });
  }
  profiles.push(...grokProfiles(stateRoot, env));
  if (modelConnections) {
    const connected = [
      connectedCodexProfile(stateRoot, modelConnections, env),
      connectedQwenProfile(stateRoot, modelConnections, env),
    ];
    for (const profile of connected) if (profile) profiles.push(profile);
  }
  for (const profile of profiles)
    installedHarnessType(
      profile.kind,
      profile.hostSocket
        ? "host"
        : (profile.connectionSource ?? (profile.deployment === "remote" ? "remote" : "process")),
    );
  return profiles;
}
