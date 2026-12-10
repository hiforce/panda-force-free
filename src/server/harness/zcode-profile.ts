import { rm } from "node:fs/promises";
import { join } from "node:path";
import { HarnessError } from "../../shared/harness/contracts.js";
import { zcodeImageRenderer } from "./adapters/zcode-image.js";
import { ZCodeHarnessAgent } from "./adapters/zcode.js";
import {
  operatorPath,
  prepareProfileHome,
  profileEntries,
  profileEnvironment,
  profileIdentity,
} from "./profile-configuration.js";
import type { HarnessProfile } from "./registry.js";
import type { HarnessProfileProvider } from "./profile-provider.js";

export function zcodeSelection(profile: Readonly<Record<string, unknown>>) {
  const { providerId, model, efforts, defaultEffort } = profile;
  if (typeof providerId !== "string" || !providerId.trim() || typeof model !== "string" || !model.trim())
    throw new HarnessError("invalidInput");
  if (
    (efforts !== undefined &&
      (!Array.isArray(efforts) ||
        efforts.length > 16 ||
        !efforts.every((value) => typeof value === "string" && value.trim()))) ||
    (defaultEffort !== undefined &&
      (typeof defaultEffort !== "string" || !Array.isArray(efforts) || !efforts.includes(defaultEffort)))
  )
    throw new HarnessError("invalidInput");
  return { providerId, model, efforts, defaultEffort };
}

export function zcodeProfiles(stateRoot: string, env: NodeJS.ProcessEnv): HarnessProfile[] {
  const profiles: HarnessProfile[] = [];
  for (const profile of profileEntries(env.PANDA_FORCE_ZCODE_HARNESS_PROFILES)) {
    const identity = profileIdentity(profile),
      command = operatorPath(profile.command),
      builtinConfig = operatorPath(profile.builtinConfig),
      providerConfig = operatorPath(profile.providerConfig);
    const selection = zcodeSelection(profile);
    profiles.push({
      ...identity,
      kind: "zcode",
      deployment: "local",
      ...(profile.creationImageHome === undefined
        ? {}
        : { creationImage: zcodeImageRenderer(operatorPath(profile.creationImageHome)) }),
      conversationOnly: true,
      applicationScopes: ["bots", "creation", "project-memory"],
      isolatedApplicationWorkspace: true,
      factory: {
        create: async (runtime, { owner, scopeId, cwd, application }) => {
          const home = await prepareProfileHome(stateRoot, "zcode", runtime.id, owner, scopeId);
          const nativeEnv: NodeJS.ProcessEnv = {
            ...profileEnvironment(env, [
              "PATH",
              "LANG",
              "LC_ALL",
              "SSL_CERT_FILE",
              "HTTPS_PROXY",
              "HTTP_PROXY",
              "NO_PROXY",
            ]),
            HOME: home,
            XDG_CONFIG_HOME: join(home, "config"),
            XDG_DATA_HOME: join(home, "data"),
            XDG_CACHE_HOME: join(home, "cache"),
            ZCODE_BUILTIN_PROVIDER_CONFIG_FILE: builtinConfig,
            ZCODE_PERSONAL_PROVIDER_CONFIG_FILE: providerConfig,
          };
          return new ZCodeHarnessAgent({
            command,
            cwd,
            env: nativeEnv,
            ...selection,
            application,
            cleanup: async () => {
              if (application || /^(catalog|ping|probe)-/.test(scopeId))
                await rm(home, { recursive: true, force: true });
            },
          });
        },
      },
    });
  }
  return profiles;
}

export const zcodeProfileProvider: HarnessProfileProvider = {
  kind: "zcode",
  register: ({ stateRoot, env }) => ({
    initialProfiles: () => zcodeProfiles(stateRoot, env),
    hostProfile: ({ socketPath, configuration }) => {
      const selection = zcodeSelection(configuration);
      return {
        factory: { create: async (_runtime, { cwd }) => new ZCodeHarnessAgent({ socketPath, cwd, ...selection }) },
      };
    },
  }),
};
