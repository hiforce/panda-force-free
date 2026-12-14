import { isAbsolute, join } from "node:path";
import { containerKeyId } from "./container-key.js";
import { CredentialCipher } from "../security/crypto/cipher.js";
import { FileCredentialKey, initializableCredentialKey } from "../security/crypto/file-key.js";
import type { RecordStore } from "../storage-records/contracts.js";
import type { RouteContext } from "../http/router.js";
import { installedConnectorTypes } from "./type-catalog.js";
import { connectorRecordKind, SystemConnectorRegistry } from "./registry.js";
import { gitWorkspaceRecordKind } from "./git-workspace-bindings.js";
import { ConnectorError } from "./errors.js";
import { observeGitHostKey } from "./git-host-key.js";
import { GitEndpointPolicy } from "./git-settings.js";
import { gitConnectorAdapter } from "./git-adapter.js";
import { modelConnectorAdapter } from "./model-adapter.js";
import type { ConnectorAdapterFactory, ConnectorPrincipal } from "./ports.js";
import { systemConnectorRoutes } from "./routes.js";

export function createSystemConnectorFeature(options: {
  stateRoot: string;
  metadata: RecordStore;
  principal(context: RouteContext): ConnectorPrincipal;
  env?: NodeJS.ProcessEnv;
}) {
  const env = options.env ?? process.env;
  const path = env.PANDA_FORCE_SYSTEM_CONNECTOR_KEY_FILE ?? join(options.stateRoot, "config", "system-connectors-key");
  if (!isAbsolute(path)) throw new Error("System connector credential key must be an absolute path");
  const keys = env.PANDA_FORCE_SYSTEM_CONNECTOR_KEY_FILE
    ? new FileCredentialKey(path)
    : initializableCredentialKey(
        path,
        async () =>
          Number(!!(await options.metadata.read(containerKeyId))) +
          (await options.metadata.list(connectorRecordKind, "installation", { limit: 1 })).length +
          (await options.metadata.list(gitWorkspaceRecordKind, "installation", { limit: 1 })).length,
      );
  const policy = new GitEndpointPolicy(env, options.metadata);
  const adapters = new Map<string, ConnectorAdapterFactory>([
    ["git-repository", () => gitConnectorAdapter(env, undefined, policy)],
    ["model-provider", () => modelConnectorAdapter(env)],
  ]);
  const cipher = new CredentialCipher(keys);
  const registry = new SystemConnectorRegistry(
    options.metadata,
    cipher,
    installedConnectorTypes(adapters),
    env.PANDA_FORCE_HARNESS_PROCESS_SOCKET || env.PANDA_FORCE_GIT_CHECKOUT_ONLY === "true"
      ? (env.PANDA_FORCE_GIT_AGENT_DIR ?? join(options.stateRoot, "config", "git-agent"))
      : undefined,
  );

  let observing = 0;
  return {
    registry,
    policy,
    cipher,
    routes: systemConnectorRoutes(
      registry,
      options.principal,
      async (repository) => {
        if (observing >= 3) throw new ConnectorError("unavailable");
        observing++;
        try {
          return await observeGitHostKey(policy, repository, AbortSignal.timeout(9000));
        } finally {
          observing--;
        }
      },
      policy.access,
    ),
  };
}
