import { homedir } from "node:os";
import { resolve } from "node:path";
import { HarnessError } from "../../shared/harness/contracts.js";
import { AcpSessionAgent, type AcpLaunchOptions } from "./adapters/acp-session.js";
import {
  assertPrivateAccountHome,
  operatorPath,
  profileEntries,
  profileEnvironment,
  profileIdentity,
} from "./profile-configuration.js";
import type { HarnessProfile } from "./registry.js";
import type { HarnessProfileProvider } from "./profile-provider.js";

export function minimaxAgent(launch: AcpLaunchOptions) {
  return new AcpSessionAgent(launch, {
    args: ["acp"],
    effortId: "thinkingEffort",
    // MiniMax Code advertises both M4 choices, but turns using the empty variant can reject reasoning.
    modelForPrompt: (model) => (model === "m:minimax:MiniMax-M4:v:" ? model + "thinking" : model),
    permissionModeId: "permissionMode",
    permissionMode: "ask",
    permissionModes: ["ask", "full-access"],
    nativeModes: { ask: "default", "full-access": "bypassPermissions" },
  });
}

export function minimaxProfiles(env: NodeJS.ProcessEnv): HarnessProfile[] {
  return profileEntries(env.PANDA_FORCE_MINIMAX_CODE_HARNESS_PROFILES).map((profile) => {
    const identity = profileIdentity(profile);
    const command = operatorPath(profile.command ?? "/usr/local/bin/mcode");
    const accountHome = resolve(operatorPath(profile.accountHome));
    const deployment = profile.deployment ?? "local";
    if (deployment !== "local" && deployment !== "container") throw new HarnessError("invalidInput");
    if (accountHome === resolve(homedir()) || accountHome === resolve(env.HOME || homedir()))
      throw new HarnessError("invalidInput");
    return {
      ...identity,
      kind: "minimax-code",
      deployment,
      conversationOnly: true,
      factory: {
        create: async (_runtime, { cwd }) => {
          await assertPrivateAccountHome(accountHome);
          return minimaxAgent({
            command,
            cwd,
            env: {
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
              MINIMAX_DATA_DIR: accountHome,
            },
          });
        },
      },
    };
  });
}

export const minimaxProfileProvider: HarnessProfileProvider = {
  kind: "minimax-code",
  register: ({ env }) => ({
    initialProfiles: () => minimaxProfiles(env),
    hostProfile: ({ socketPath }) => ({
      factory: { create: async (_runtime, { cwd }) => minimaxAgent({ socketPath, cwd }) },
    }),
  }),
};
