import { installedHarnessType } from "../plugins/harness-types.js";
import { HarnessError } from "../../shared/harness/contracts.js";
import { createCodexDriver } from "../engines/codex.js";
import { createCodexHarnessAgent } from "./adapters/codex.js";
import type { ModelConnectionResolver } from "./model-connections.js";
import { openModelGateway } from "./model-gateway.js";
import { prepareProfileHome, profileEnvironment } from "./profile-configuration.js";
import type { HarnessProfile } from "./registry.js";

/** A separately configured native provider never uses the shared Codex account or its credential files. */
export function connectedCodexProfile(
  stateRoot: string,
  connections: ModelConnectionResolver,
  env: NodeJS.ProcessEnv,
): HarnessProfile | undefined {
  // The gateway is intentionally loopback-only; do not advertise this profile for an isolated
  // external worker whose network namespace and credential lifecycle we cannot guarantee.
  if (
    env.PANDA_FORCE_HARNESS_PROCESS_SOCKET ||
    env.PANDA_FORCE_MEDIA_EXECUTOR_SOCKET ||
    env.PANDA_FORCE_MEDIA_EXECUTOR_TOKEN_FILE ||
    !Bun.which("codex", { PATH: env.PATH })
  )
    return;
  const definition = installedHarnessType("codex", "process");
  if (definition.modelConnectorProtocol !== "responses") return;
  return {
    id: "codex-model-connector",
    name: definition.name,
    kind: "codex",
    deployment: "container",
    connectionSource: "process",
    modelConnectorProtocol: definition.modelConnectorProtocol,
    conversationOnly: true,
    factory: {
      async create(runtime, scope) {
        if (scope.sharedCodex || scope.application || (scope.permissionMode && scope.permissionMode !== "ask"))
          throw new HarnessError("capabilityUnavailable");
        const home = await prepareProfileHome(
          stateRoot,
          "codex-model-connector",
          runtime.id,
          scope.owner,
          scope.scopeId,
          runtime.modelConnectorScope ?? "",
        );
        const gateway = await openModelGateway(connections, runtime, scope.owner, "responses");
        let closed = false;
        try {
          const driver = createCodexDriver({
            connection: { mode: "isolated" },
            defaultCwd: scope.cwd,
            processEnvironment: {
              ...profileEnvironment(env, ["PATH", "LANG", "LC_ALL", "SSL_CERT_FILE", "SSL_CERT_DIR", "TERM", "TMPDIR"]),
              HOME: home,
              CODEX_HOME: home,
              CODEX_SQLITE_HOME: home,
              NO_PROXY: "127.0.0.1",
              PANDA_FORCE_MODEL_SESSION_TOKEN: gateway.token,
            },
            processArguments: [
              "-c",
              "model=" + JSON.stringify(gateway.model),
              "-c",
              'model_provider="panda_connector"',
              "-c",
              'model_providers.panda_connector.name="PandaForce model connection"',
              "-c",
              "model_providers.panda_connector.base_url=" + JSON.stringify(gateway.baseUrl),
              "-c",
              'model_providers.panda_connector.env_key="PANDA_FORCE_MODEL_SESSION_TOKEN"',
              "-c",
              'model_providers.panda_connector.wire_api="responses"',
              "-c",
              "model_providers.panda_connector.requires_openai_auth=false",
              "-c",
              "model_providers.panda_connector.supports_websockets=false",
              "-c",
              'shell_environment_policy.inherit="core"',
              "-c",
              "shell_environment_policy.ignore_default_excludes=false",
              "-c",
              'shell_environment_policy.exclude=["PANDA_FORCE_MODEL_SESSION_TOKEN"]',
            ],
            version: "1",
            isShuttingDown: () => closed,
          });
          return gateway.bind(
            createCodexHarnessAgent(
              driver,
              async () => {
                if (closed) return;
                closed = true;
                gateway.close();
                driver.cancelRestart();
                driver.stop();
                for (let attempt = 0; attempt < 10 && !driver.fullyStopped(); attempt++) await Bun.sleep(25);
                if (!driver.fullyStopped()) driver.stop("SIGKILL");
              },
              !!scope.persistentConversation,
              gateway.model,
            ),
          );
        } catch (error) {
          gateway.close();
          throw error;
        }
      },
    },
  };
}
