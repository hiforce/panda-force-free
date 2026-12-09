import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { HARNESS_PERMISSION_MODES, HarnessError, type HarnessPermissionMode } from "../../shared/harness/contracts.js";
import { allowsNativeOutputWrite } from "../engines/native-output-files.js";
import { acpRecord } from "./adapters/acp.js";
import { AcpSessionAgent } from "./adapters/acp-session.js";
import { AntigravityHarnessAgent, antigravityApplicationAgent } from "./adapters/antigravity.js";
import { remoteAcpLaunch } from "./auth/remote-acp.js";
import {
  assertPrivateAccountHome,
  operatorPath,
  profileEntries,
  profileEnvironment,
  profileIdentity,
} from "./profile-configuration.js";
import type { HarnessProfile } from "./registry.js";

const claudeNativeModes = {
  ask: "default",
  "accept-edits": "acceptEdits",
  plan: "plan",
  "always-approve": "auto",
  "deny-unapproved": "dontAsk",
  "full-access": "bypassPermissions",
} as const satisfies Record<HarnessPermissionMode, string>;

export function claudeAgent(
  connection: ConstructorParameters<typeof AcpSessionAgent>[0],
  application?: ConstructorParameters<typeof AcpSessionAgent>[1]["application"],
) {
  return new AcpSessionAgent(connection, {
    args: [],
    effortId: "effort",
    permissionMode: "ask",
    permissionModes: [...HARNESS_PERMISSION_MODES],
    nativeModes: claudeNativeModes,
    checkAuthStatus: true,
    supportsLegacyExplicitSteering: (agent) => {
      if (agent.name !== "@agentclientprotocol/claude-agent-acp" || typeof agent.version !== "string") return false;
      const version = /^(\d+)\.(\d+)\.(\d+)$/.exec(agent.version);
      if (!version) return false;
      const major = Number(version[1]),
        minor = Number(version[2]),
        patch = Number(version[3]);
      // Older Claude extension versions may start a detached turn if the original has settled.
      return major > 0 || minor > 110 || (minor === 110 && patch >= 1);
    },
    application,
    ...(application
      ? {
          allowApplicationTool: (tool: Record<string, unknown>) =>
            !!application.nativeOutput &&
            tool.name === "Write" &&
            tool.kind === "edit" &&
            allowsNativeOutputWrite(connection.cwd, acpRecord(tool.rawInput).file_path),
          applicationMeta: {
            systemPrompt: application.instructions,
            claudeCode: {
              options: {
                tools: application.nativeOutput ? ["Write"] : [],
                settingSources: [],
                strictMcpConfig: true,
                allowDangerouslySkipPermissions: false,
                allowedTools: (application.toolNames ?? []).map(
                  (name) => `mcp__${application.mcpServer.name}__${name}`,
                ),
              },
            },
          },
        }
      : {}),
  });
}

export function nativeAcpProfiles(env: NodeJS.ProcessEnv): HarnessProfile[] {
  const profiles: HarnessProfile[] = [];
  for (const profile of profileEntries(env.PANDA_FORCE_ANTIGRAVITY_HARNESS_PROFILES)) {
    const identity = profileIdentity(profile),
      command = operatorPath(profile.command ?? "/usr/local/bin/agy"),
      accountHome = resolve(operatorPath(profile.accountHome));
    const deployment = profile.deployment ?? "local";
    if (deployment !== "local" && deployment !== "container") throw new HarnessError("invalidInput");
    profiles.push({
      ...identity,
      kind: "antigravity",
      deployment,
      conversationOnly: true,
      applicationScopes: ["bots", "creation", "project-memory"],
      isolatedApplicationWorkspace: true,
      factory: {
        create: async (_runtime, { cwd, permissionMode, application }) => {
          if (accountHome === resolve(homedir())) throw new HarnessError("invalidInput");
          const nativeEnv: NodeJS.ProcessEnv = {
            ...profileEnvironment(env, [
              "PATH",
              "LANG",
              "LC_ALL",
              "SSL_CERT_FILE",
              "SSL_CERT_DIR",
              "HTTPS_PROXY",
              "HTTP_PROXY",
              "NO_PROXY",
            ]),
            HOME: accountHome,
          };
          const launch = { command, cwd, env: nativeEnv };
          return application
            ? antigravityApplicationAgent(launch, application)
            : new AntigravityHarnessAgent(launch, permissionMode);
        },
      },
    });
  }
  for (const profile of profileEntries(env.PANDA_FORCE_CLAUDE_CODE_HARNESS_PROFILES)) {
    const identity = profileIdentity(profile);
    if (profile.deployment === "remote") {
      const launch = remoteAcpLaunch(profile);
      profiles.push({
        ...identity,
        kind: "claude-code",
        deployment: "remote",
        conversationOnly: true,
        applicationScopes: ["creation"],
        factory: {
          create: async (_runtime, { cwd, application }) => claudeAgent(await launch(cwd), application),
        },
      });
      continue;
    }
    const command = operatorPath(profile.command),
      claudeCommand = operatorPath(profile.claudeCommand),
      accountHome = resolve(operatorPath(profile.accountHome));
    const deployment = profile.deployment ?? "local";
    if (deployment !== "local" && deployment !== "container") throw new HarnessError("invalidInput");
    profiles.push({
      ...identity,
      kind: "claude-code",
      deployment,
      conversationOnly: true,
      applicationScopes: ["bots", "creation", "project-memory"],
      isolatedApplicationWorkspace: true,
      factory: {
        create: async (_runtime, { cwd, application }) => {
          await assertPrivateAccountHome(accountHome);
          const nativeEnv: NodeJS.ProcessEnv = {
            ...profileEnvironment(env, ["PATH", "LANG", "LC_ALL", "SSL_CERT_FILE", "SSL_CERT_DIR"]),
            HOME: accountHome,
            CLAUDE_CONFIG_DIR: join(accountHome, ".claude"),
            CLAUDE_CODE_EXECUTABLE: claudeCommand,
            CLAUDE_AGENT_ACP_PROTOCOL: "v1",
            DISABLE_AUTOUPDATER: "1",
          };
          return claudeAgent({ command, cwd, env: nativeEnv }, application);
        },
      },
    });
  }
  return profiles;
}
