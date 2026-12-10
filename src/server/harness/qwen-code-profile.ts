import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { chmod, mkdir, open, readFile, realpath, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import { HarnessError } from "../../shared/harness/contracts.js";
import { isRecord, recordOrEmpty as acpRecord } from "../../shared/records.js";
import { nativeProcessLaunchSocket, nativeProcessScratch } from "../engines/native-process.js";
import { QwenCodeHarnessAgent } from "./adapters/qwen-code.js";
import { connectedQwenProfile } from "./connected-qwen-profile.js";
import { operatorPath, prepareProfileHome, profileEntries, profileIdentity } from "./profile-configuration.js";
import type { HarnessProfile } from "./registry.js";
import type { HarnessProfileProvider } from "./profile-provider.js";

export function qwenCodeProfiles(stateRoot: string, env: NodeJS.ProcessEnv): HarnessProfile[] {
  const profiles: HarnessProfile[] = [];
  for (const profile of profileEntries(env.PANDA_FORCE_QWEN_CODE_HARNESS_PROFILES)) {
    const identity = profileIdentity(profile);
    const command = operatorPath(profile.command ?? "/usr/local/bin/qwen");
    const settingsFile = operatorPath(profile.settingsFile);
    const deployment = profile.deployment ?? "local";
    if (deployment !== "local" && deployment !== "container") throw new HarnessError("invalidInput");
    const localApplication = !nativeProcessLaunchSocket(env);
    profiles.push({
      ...identity,
      kind: "qwen-code",
      deployment,
      conversationOnly: true,
      ...(localApplication
        ? {
            applicationScopes: ["creation"] as const,
            creationRequiresOptIn: true,
            isolatedApplicationWorkspace: true,
          }
        : {}),
      factory: {
        create: async (runtime, { owner, scopeId, cwd, application }) => {
          if (application && !localApplication) throw new HarnessError("capabilityUnavailable", 409);
          // Application and process worker share only the dedicated Harness scratch volume.
          const relayed = !!nativeProcessLaunchSocket(env);
          const root = relayed ? await nativeProcessScratch(env) : stateRoot;
          const home = await prepareProfileHome(root, "qwen-code", runtime.id, owner, scopeId);
          const configDirectory = join(home, ".qwen");
          await mkdir(configDirectory, { recursive: true, mode: 0o700 });
          if ((await realpath(configDirectory)) !== configDirectory) throw new HarnessError("forbidden", 403);
          await chmod(configDirectory, 0o700);
          const settingsBytes = await readFile(settingsFile);
          if (settingsBytes.length > 256 * 1024) throw new HarnessError("invalidInput");
          let settings: unknown;
          try {
            settings = JSON.parse(settingsBytes.toString("utf8"));
          } catch {
            throw new HarnessError("invalidInput");
          }
          if (
            !isRecord(settings) ||
            !isRecord(settings.modelProviders) ||
            settings.env !== undefined ||
            acpRecord(acpRecord(settings.security).auth).apiKey !== undefined
          )
            throw new HarnessError("invalidInput");
          // Provider credentials stay in the native worker; settings contain only env-key references.
          // The managed CLI does not auto-update or send usage telemetry from private workspaces.
          const managedSettings = {
            ...settings,
            general: { ...acpRecord(settings.general), enableAutoUpdate: false },
            privacy: { ...acpRecord(settings.privacy), usageStatisticsEnabled: false },
            telemetry: { ...acpRecord(settings.telemetry), enabled: false },
            agents: { ...acpRecord(settings.agents), crossSessionMessaging: false },
            tools: { ...acpRecord(settings.tools), workflowsEnabled: false, lspEnabled: false },
            experimental: { ...acpRecord(settings.experimental), cron: false },
          };
          const file = join(configDirectory, "settings.json");
          const temporary = join(configDirectory, "settings-" + randomUUID() + ".json");
          const handle = await open(temporary, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY, 0o600);
          try {
            await handle.writeFile(JSON.stringify(managedSettings));
          } finally {
            await handle.close();
          }
          await rename(temporary, file);
          const nativeEnv: NodeJS.ProcessEnv = {
            HOME: home,
            XDG_CONFIG_HOME: join(home, "config"),
            XDG_DATA_HOME: join(home, "data"),
            XDG_CACHE_HOME: join(home, "cache"),
            DISABLE_AUTOUPDATER: "1",
          };
          for (const key of ["PATH", "LANG", "LC_ALL", "SSL_CERT_FILE", "SSL_CERT_DIR", "NO_PROXY"])
            if (env[key]) nativeEnv[key] = env[key];
          if (!relayed) {
            for (const key of ["PANDA_FORCE_QWEN_CODE_API_KEY_FILE", "QWEN_CODE_API_KEY"])
              if (env[key]) nativeEnv[key] = env[key];
          }
          return new QwenCodeHarnessAgent(
            { command, cwd, env: nativeEnv },
            async () => {
              if (/^(catalog|ping|probe|application)-/.test(scopeId)) await rm(home, { recursive: true, force: true });
            },
            !!application,
            application,
          );
        },
      },
    });
  }
  return profiles;
}

export const qwenCodeProfileProvider: HarnessProfileProvider = {
  kind: "qwen-code",
  register: ({ stateRoot, env, modelConnections }) => ({
    initialProfiles: () => qwenCodeProfiles(stateRoot, env),
    hostProfile: ({ socketPath }) => ({
      factory: { create: async (_runtime, { cwd }) => new QwenCodeHarnessAgent({ socketPath, cwd }) },
    }),
    connectedProfile: () => modelConnections && connectedQwenProfile(stateRoot, modelConnections, env),
  }),
};
