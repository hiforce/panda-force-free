import { stat } from "node:fs/promises";
import { homedir } from "node:os";
import { HarnessError } from "../../shared/harness/contracts.js";
import { resolveAppServerConnection } from "../bridge/app-server-connection.js";
import { createCodexApplicationEngine } from "../engines/application-tools/codex.js";
import { createCodexDriver } from "../engines/codex.js";
import { installedHarnessType } from "../plugins/harness-types.js";
import { createCodexHarnessAgent } from "./adapters/codex.js";
import { managedCodexFactory } from "./codex-profile.js";
import { connectedCodexProfile } from "./connected-codex-profile.js";
import { operatorSocketPath, profileEntries, profileIdentity } from "./profile-configuration.js";
import type { HarnessProfileProvider } from "./profile-provider.js";
import type { HarnessProfile } from "./registry.js";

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
      return createCodexHarnessAgent(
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

export const codexProfileProvider: HarnessProfileProvider = {
  kind: "codex",
  register({ stateRoot, driver, env, modelConnections }) {
    const managedCodex = managedCodexFactory(stateRoot, driver, env);
    const connection = resolveAppServerConnection(env, env.HOME || homedir());
    const sharedSocket = connection.mode === "shared" ? connection.socketPath : undefined;
    return {
      initialProfiles() {
        const profiles: HarnessProfile[] = [
          {
            id: "codex",
            name: installedHarnessType("codex").name,
            kind: "codex",
            deployment: "local",
            connectionSource: sharedSocket ? "host" : "process",
            applicationCompatible: true,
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
        return profiles;
      },
      hostProfile({ socketPath }) {
        return {
          applicationScopes: ["bots", "creation", "project-memory"],
          applicationEngine: codexSocketApplication(socketPath),
          factory: codexSocketFactory(socketPath, sharedSocket, managedCodex),
        };
      },
      connectedProfile: () => modelConnections && connectedCodexProfile(stateRoot, modelConnections, env),
    };
  },
};
