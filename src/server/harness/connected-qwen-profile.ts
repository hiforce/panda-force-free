import { accessSync, constants } from "node:fs";
import { chmod, mkdir, realpath, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { installedHarnessType } from "../plugins/harness-types.js";
import { HarnessError } from "../../shared/harness/contracts.js";
import { QWEN_CONNECTED_MAX_OUTPUT_TOKENS } from "../../shared/harness/context-budget.js";
import { QwenCodeHarnessAgent } from "./adapters/qwen-code.js";
import type { ModelConnectionResolver } from "./model-connections.js";
import { openModelGateway } from "./model-gateway.js";
import { prepareProfileHome, profileEntries, profileEnvironment } from "./profile-configuration.js";
import type { HarnessProfile } from "./registry.js";

export function connectedQwenProfile(
  stateRoot: string,
  connections: ModelConnectionResolver,
  env: NodeJS.ProcessEnv,
): HarnessProfile | undefined {
  if (
    env.PANDA_FORCE_HARNESS_PROCESS_SOCKET ||
    env.PANDA_FORCE_MEDIA_EXECUTOR_SOCKET ||
    env.PANDA_FORCE_MEDIA_EXECUTOR_TOKEN_FILE
  )
    return;
  const configured = profileEntries(env.PANDA_FORCE_QWEN_CODE_HARNESS_PROFILES).map((item) => item.command);
  const command = [Bun.which("qwen", { PATH: env.PATH }), ...configured].find((path): path is string => {
    if (typeof path !== "string" || !path.startsWith("/")) return false;
    try {
      accessSync(path, constants.X_OK);
      return true;
    } catch {
      return false;
    }
  });
  if (!command) return;
  const definition = installedHarnessType("qwen-code", "process");
  if (definition.modelConnectorProtocol !== "chat-completions") return;
  return {
    id: "qwen-code-model-connector",
    name: definition.name,
    kind: "qwen-code",
    deployment: "container",
    connectionSource: "process",
    modelConnectorProtocol: definition.modelConnectorProtocol,
    conversationOnly: true,
    applicationScopes: ["creation"],
    creationRequiresOptIn: true,
    isolatedApplicationWorkspace: true,
    factory: {
      async create(runtime, scope) {
        if (
          (scope.application && scope.application.scope !== "creation") ||
          (scope.permissionMode && scope.permissionMode !== "ask" && scope.permissionMode !== "plan")
        )
          throw new HarnessError("capabilityUnavailable");
        const home = await prepareProfileHome(
          stateRoot,
          runtime.profileId,
          runtime.id,
          scope.owner,
          scope.scopeId,
          runtime.modelConnectorScope ?? "",
        );
        const directory = join(home, ".qwen");
        await mkdir(directory, { recursive: true, mode: 0o700 });
        if ((await realpath(directory)) !== directory) throw new HarnessError("forbidden", 403);
        await chmod(directory, 0o700);
        const gateway = await openModelGateway(connections, runtime, scope.owner, "chat-completions");
        // Keep the generated native sampling limit and budget policy bound to the same effective value.
        const contextPolicy = { maxOutputTokens: QWEN_CONNECTED_MAX_OUTPUT_TOKENS };
        const temporary = join(directory, "settings-" + randomUUID() + ".json");
        try {
          await writeFile(
            temporary,
            JSON.stringify({
              modelProviders: {
                openai: [
                  {
                    id: gateway.model,
                    name: gateway.model,
                    envKey: "PANDA_FORCE_MODEL_SESSION_TOKEN",
                    baseUrl: gateway.baseUrl,
                    generationConfig: {
                      timeout: 900000,
                      streamIdleTimeoutMs: 600000,
                      samplingParams: { max_tokens: contextPolicy.maxOutputTokens },
                    },
                  },
                ],
              },
              security: { auth: { selectedType: "openai" } },
              model: { name: gateway.model },
              general: { enableAutoUpdate: false },
              privacy: { usageStatisticsEnabled: false },
              telemetry: { enabled: false },
              agents: { crossSessionMessaging: false },
              tools: { workflowsEnabled: false, lspEnabled: false },
              experimental: { cron: false },
            }),
            { mode: 0o600, flag: "wx" },
          );
          await rename(temporary, join(directory, "settings.json"));
          return gateway.bind(
            new QwenCodeHarnessAgent(
              {
                command,
                cwd: scope.cwd,
                env: {
                  ...profileEnvironment(env, ["PATH", "LANG", "LC_ALL", "SSL_CERT_FILE", "SSL_CERT_DIR"]),
                  HOME: home,
                  XDG_CONFIG_HOME: join(home, "config"),
                  XDG_DATA_HOME: join(home, "data"),
                  XDG_CACHE_HOME: join(home, "cache"),
                  DISABLE_AUTOUPDATER: "1",
                  NO_PROXY: "127.0.0.1",
                  PANDA_FORCE_MODEL_SESSION_TOKEN: gateway.token,
                },
              },
              async () => {
                gateway.close();
                if (/^(catalog|ping|probe|application)-/.test(scope.scopeId))
                  await rm(home, { recursive: true, force: true });
              },
              true,
              scope.application,
              contextPolicy,
            ),
          );
        } catch (error) {
          gateway.close();
          throw error;
        } finally {
          await rm(temporary, { force: true });
        }
      },
    },
  };
}
