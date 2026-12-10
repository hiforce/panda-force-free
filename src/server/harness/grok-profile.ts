import { randomUUID } from "node:crypto";
import { constants, existsSync } from "node:fs";
import { mkdtemp, open, readFile, rename, rm, unlink } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import { HarnessError } from "../../shared/harness/contracts.js";
import { isRecord } from "../../shared/records.js";
import { nativeProcessScratch } from "../engines/native-process.js";
import { GrokHarnessAgent } from "./adapters/grok.js";
import { grokImageRenderer } from "./adapters/grok-image.js";
import { brokerCredentialSource, credentialLease } from "./auth/remote.js";
import { accessCredentials } from "./auth/snapshot.js";
import type { HarnessCredentialLease } from "./auth/contracts.js";
import { prepareProfileHome, profileEnvironment } from "./profile-configuration.js";
import type { HarnessProfile } from "./registry.js";
import type { HarnessProfileProvider } from "./profile-provider.js";

interface GrokProfileConfig {
  id: string;
  name: string;
  command: string;
  accountHome: string;
  credentialSocket?: string;
  deployment?: "local" | "container" | "remote";
}

async function writeProfileFile(home: string, name: string, value: string) {
  const temporary = join(home, ".credential-" + randomUUID());
  const file = await open(
    temporary,
    constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
    0o600,
  );
  try {
    try {
      await file.chmod(0o600);
      await file.writeFile(value);
      await file.sync();
    } finally {
      await file.close();
    }
    await rename(temporary, join(home, name));
  } finally {
    await unlink(temporary).catch(() => {});
  }
}

export function grokProfiles(stateRoot: string, env: NodeJS.ProcessEnv): HarnessProfile[] {
  const profiles: HarnessProfile[] = [];
  let grok: GrokProfileConfig[] = [];
  if (env.PANDA_FORCE_HARNESS_PROFILES) {
    try {
      const value: unknown = JSON.parse(env.PANDA_FORCE_HARNESS_PROFILES);
      if (!Array.isArray(value) || value.length > 32) throw Error();
      grok = value as GrokProfileConfig[];
    } catch {
      throw new HarnessError("invalidInput");
    }
  } else if (existsSync(env.PANDA_FORCE_GROK_COMMAND || "/usr/local/bin/grok")) {
    grok = [
      {
        id: "grok-build",
        name: "Grok Build",
        command: env.PANDA_FORCE_GROK_COMMAND || "/usr/local/bin/grok",
        accountHome: env.PANDA_FORCE_GROK_HOME || join(homedir(), ".grok"),
        ...(env.PANDA_FORCE_GROK_AUTH_SOCKET ? { credentialSocket: env.PANDA_FORCE_GROK_AUTH_SOCKET } : {}),
      },
    ];
  }
  for (const profile of grok) {
    if (
      !isRecord(profile) ||
      typeof profile.id !== "string" ||
      typeof profile.name !== "string" ||
      typeof profile.command !== "string" ||
      typeof profile.accountHome !== "string" ||
      !isAbsolute(profile.command) ||
      !isAbsolute(profile.accountHome) ||
      (profile.credentialSocket !== undefined &&
        (typeof profile.credentialSocket !== "string" ||
          !isAbsolute(profile.credentialSocket) ||
          Buffer.byteLength(profile.credentialSocket) > 100)) ||
      (profile.deployment !== undefined && !["local", "container", "remote"].includes(profile.deployment))
    )
      throw new HarnessError("invalidInput");
    profiles.push({
      id: profile.id,
      name: profile.name,
      kind: "grok-build",
      applicationScopes: ["project-memory"],
      creationImage: grokImageRenderer(profile, env),
      deployment: profile.deployment ?? "local",
      factory: {
        create: async (runtime, scope) => {
          const scratch = await nativeProcessScratch();
          const home = await prepareProfileHome(stateRoot, runtime.id, scope.owner, scope.scopeId);
          await writeProfileFile(
            home,
            "config.toml",
            "[cli]\nauto_update = false\nuse_leader = false\n[features]\nshared_daemon = false\n",
          );
          if (scope.application) {
            // Scoped applications may discover only their leased MCP endpoint, including after project config merges.
            await writeProfileFile(
              home,
              "requirements.toml",
              [
                `allowed_mcp_servers = [{ server_url = ${JSON.stringify(scope.application.mcpServer.url)} }]`,
                "enable_all_project_mcp_servers = false",
                "plugin_auto_update = false",
                "allow_managed_hooks_only = true",
                "[managed_mcps]",
                "enabled = false",
                "gateway_tools_enabled = false",
                ...["claude", "cursor", "codex"].flatMap((name) => [
                  `[compat.${name}]`,
                  "hooks = false",
                  "skills = false",
                  ...(name === "codex" ? [] : ["agents = false", "mcps = false", "rules = false"]),
                ]),
                "[features]",
                "backend_tools = false",
                "image_gen = false",
                "video_gen = false",
                "feedback = false",
                "codebase_indexing = false",
              ].join("\n") + "\n",
            );
          }
          const nativeEnv: NodeJS.ProcessEnv = {
            ...profileEnvironment(env, [
              "PATH",
              "HOME",
              "LANG",
              "LC_ALL",
              "TMPDIR",
              "SSL_CERT_FILE",
              "SSL_CERT_DIR",
              "HTTPS_PROXY",
              "HTTP_PROXY",
              "NO_PROXY",
              "NODE_PATH",
              "PANDA_FORCE_CREATIVE_HOME",
              "PLAYWRIGHT_BROWSERS_PATH",
            ]),
            GROK_HOME: home,
            GROK_DISABLE_AUTOUPDATER: "1",
            GROK_SHARED_DAEMON: "false",
          };
          // Unix socket paths have a small OS limit; the durable account directory can be arbitrarily deep.
          const socketDirectory = await mkdtemp(join(scratch, "pf-grok-"));
          let credentials: HarnessCredentialLease | undefined;
          try {
            if (profile.credentialSocket) {
              credentials = await credentialLease(
                brokerCredentialSource(profile.credentialSocket),
                async (snapshot) => {
                  const principalFile = join(home, "credential-principal.json");
                  try {
                    if (JSON.parse(await readFile(principalFile, "utf8")) !== snapshot.principal)
                      throw new HarnessError("authentication", 503);
                  } catch (error) {
                    if (!(error && typeof error === "object" && "code" in error && error.code === "ENOENT"))
                      throw error;
                    await writeProfileFile(home, "credential-principal.json", JSON.stringify(snapshot.principal));
                  }
                  await writeProfileFile(home, "auth.json", JSON.stringify(snapshot.credentials));
                },
              );
            } else {
              // Legacy operator-owned snapshots stay supported without granting refresh capability to an agent.
              try {
                const snapshot: unknown = JSON.parse(await readFile(join(profile.accountHome, "auth.json"), "utf8"));
                await writeProfileFile(home, "auth.json", JSON.stringify(accessCredentials(snapshot)));
              } catch {
                throw new HarnessError("authentication", 503);
              }
            }
            return new GrokHarnessAgent({
              command: profile.command,
              args: [
                "--no-auto-update",
                "--no-subagents",
                "--leader-socket",
                join(socketDirectory, "leader.sock"),
                "agent",
                "stdio",
              ],
              cwd: scope.cwd,
              env: nativeEnv,
              application: scope.application,
              ...(credentials ? { credentials } : {}),
              cleanup: async () => {
                await credentials?.close();
                await unlink(join(home, "auth.json")).catch(() => {});
                await rm(socketDirectory, { recursive: true, force: true });
                if (scope.application || scope.scopeId.startsWith("catalog-"))
                  await rm(home, { recursive: true, force: true });
              },
            });
          } catch (error) {
            await credentials?.close();
            await unlink(join(home, "auth.json")).catch(() => {});
            await rm(socketDirectory, { recursive: true, force: true });
            throw error;
          }
        },
      },
    });
  }
  return profiles;
}

export const grokProfileProvider: HarnessProfileProvider = {
  kind: "grok-build",
  register: ({ stateRoot, env }) => ({
    lateProfiles: () => grokProfiles(stateRoot, env),
    hostProfile: ({ socketPath }) => ({
      factory: { create: async (_runtime, { cwd }) => new GrokHarnessAgent({ socketPath, cwd }) },
    }),
  }),
};
