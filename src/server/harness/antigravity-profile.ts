import { antigravityImageRenderer } from "./adapters/antigravity-image.js";
import { execFile } from "node:child_process";
import { realpath } from "node:fs/promises";
import { promisify } from "node:util";
import { homedir } from "node:os";
import { resolve } from "node:path";
import { HarnessError } from "../../shared/harness/contracts.js";
import { AntigravityHarnessAgent, antigravityApplicationAgent } from "./adapters/antigravity.js";
import {
  operatorSocketPath,
  operatorPath,
  profileEntries,
  profileEnvironment,
  profileIdentity,
} from "./profile-configuration.js";
import type { HarnessProfileProvider } from "./profile-provider.js";
import type { HarnessProfile } from "./registry.js";

function antigravityProfiles(env: NodeJS.ProcessEnv): HarnessProfile[] {
  const profiles: HarnessProfile[] = [];
  for (const profile of profileEntries(env.PANDA_FORCE_ANTIGRAVITY_HARNESS_PROFILES)) {
    const identity = profileIdentity(profile),
      command = operatorPath(profile.command ?? "/usr/local/bin/agy"),
      accountHome = resolve(operatorPath(profile.accountHome));
    const deployment = profile.deployment ?? "local";
    if (deployment !== "local" && deployment !== "container") throw new HarnessError("invalidInput");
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
    profiles.push({
      ...identity,
      kind: "antigravity",
      async prepareRuntime() {
        if (command !== "/usr/local/bin/agy") return;
        try {
          if ((await realpath(command)) === "/opt/panda-antigravity/launcher")
            await promisify(execFile)(command, ["--panda-prefetch"], { timeout: 205_000 });
        } catch {
          throw new HarnessError("runtimeInstallFailed", 503);
        }
      },
      deployment,
      ...(accountHome === resolve(homedir())
        ? {}
        : {
            creationImage: antigravityImageRenderer({
              binary: command,
              env: nativeEnv,
            }),
          }),
      conversationOnly: true,
      applicationScopes: ["bots", "creation", "project-memory"],
      isolatedApplicationWorkspace: true,
      factory: {
        create: async (_runtime, { cwd, permissionMode, application }) => {
          if (accountHome === resolve(homedir())) throw new HarnessError("invalidInput");
          const launch = { command, cwd, env: nativeEnv };
          return application
            ? antigravityApplicationAgent(launch, application)
            : new AntigravityHarnessAgent(launch, permissionMode);
        },
      },
    });
  }
  return profiles;
}

export const antigravityProfileProvider: HarnessProfileProvider = {
  kind: "antigravity",
  register: ({ env }) => ({
    initialProfiles: () => antigravityProfiles(env),
    hostProfile: ({ socketPath, configuration }) => {
      const scoped =
        configuration.applicationSocketPath === undefined
          ? undefined
          : operatorSocketPath(configuration.applicationSocketPath);
      if (scoped === socketPath) throw new HarnessError("invalidInput");
      return {
        ...(scoped
          ? {
              applicationMcpTransport: "workspace-socket" as const,
              creationImage: antigravityImageRenderer({ socketPath: scoped }),
              applicationScopes: ["creation", "bots", "project-memory"] as const,
              isolatedApplicationWorkspace: true,
            }
          : {}),
        factory: {
          create: async (_runtime, { cwd, permissionMode, application }) => {
            if (!application) return new AntigravityHarnessAgent({ socketPath, cwd }, permissionMode);
            if (!scoped) throw new HarnessError("capabilityUnavailable", 409);
            return antigravityApplicationAgent({ socketPath: scoped, cwd }, application);
          },
        },
      };
    },
  }),
};
