import type { Database } from "bun:sqlite";
import { dirname, join } from "node:path";
import { mapMetadata } from "../../shared/async-value.js";
import type { RemoteSites } from "../../shared/connections/remote-files.js";
import type { AccountProviderFactory } from "../connections/accounts/ports.js";
import { SocialAccountRepository } from "../connections/accounts/repository.js";
import { LocalTargets } from "../connections/adapters/local-targets.js";
import { localConnector } from "../connections/adapters/local-connector.js";
import { sftpConnector } from "../connections/adapters/sftp-connector.js";
import type { ConnectionConnector, ConnectionSecrets } from "../connections/connector-port.js";
import { ConnectionRegistry } from "../connections/registry.js";
import { systemPluginCatalog, type SystemPluginDefinition } from "../plugins/system-catalog.js";
import { XOAuthProvider } from "../connections/adapters/x/oauth.js";
import { CredentialRepository } from "../connections/credentials/repository.js";
import { ConnectionError } from "../connections/errors.js";
import { publicationRoots, sftpLimits } from "../connections/integration/config.js";
import { createPublicationConnections } from "../connections/integration/feature.js";
import { connectionKey } from "../connections/integration/key-provider.js";
import { createMySQLPublicationConnections } from "../connections/integration/mysql-feature.js";
import { mysqlConnectionKey } from "../connections/integration/mysql-key-provider.js";
import type { PublicationConnectionRuntime } from "../connections/integration/runtime.js";
import { OAuthAttempts } from "../connections/oauth/attempts.js";
import { OAuthHttp } from "../security/oauth/http.js";
import type { ConnectionPersistence } from "../connections/persistence.js";
import { ConnectionRepository } from "../connections/repository.js";
import { SftpSites } from "../remote-files/site.js";
import { SftpFileFactory } from "../remote-files/sftp.js";
import { CredentialCipher } from "../security/crypto/cipher.js";

interface ConnectionOptions<ProjectCheck = unknown> {
  stateRoot: string;
  requireProject: (id: string) => ProjectCheck;
  env?: NodeJS.ProcessEnv;
  remoteSites?: RemoteSites;
  providers?: Record<"x", AccountProviderFactory>;
}

function protectedConnectionRoots(stateRoot: string, keyPath: string, sourceRoots: string[]) {
  if (!Array.isArray(sourceRoots)) throw new ConnectionError("invalidRoots", 503);
  return [
    ...["config", "data", "logs", "uploads", "plugins", "cache"].map((name) => join(stateRoot, name)),
    dirname(keyPath),
    ...sourceRoots,
  ];
}

/** Only application composition binds installed descriptors to native publication adapters. */
function publicationRegistry(
  runtime: Pick<PublicationConnectionRuntime, "targets" | "sites">,
  secrets: ConnectionSecrets,
) {
  const adapters = new Map<string, () => ConnectionConnector>([
    ["publication-local", () => localConnector(runtime.targets)],
    ["publication-sftp", () => sftpConnector(runtime.sites, secrets)],
  ]);
  return new ConnectionRegistry(
    systemPluginCatalog().bind(
      "storage",
      new Map(
        Array.from(adapters, ([id, factory]) => [
          id,
          (plugin: SystemPluginDefinition) => {
            const adapter = factory();
            if (adapter.id !== plugin.typeId) throw new Error("Storage publication plugin identity mismatch");
            return adapter;
          },
        ]),
      ),
      (plugin) => plugin.data.scope === "publication",
    ),
  );
}

function connectionRuntime(
  options: ConnectionOptions,
  key: ReturnType<typeof connectionKey>,
  protectedRoots: () => string[] | Promise<string[]>,
): PublicationConnectionRuntime {
  const cipher = new CredentialCipher(key.provider);
  const targets = new LocalTargets(publicationRoots(options.stateRoot, options.env), protectedRoots);
  const sites = options.remoteSites ?? new SftpSites(new SftpFileFactory(sftpLimits(options.env)));
  return {
    cipher,
    targets,
    sites,
    registry: (secrets) => publicationRegistry({ targets, sites }, secrets),
    providers: options.providers ?? { x: (config) => new XOAuthProvider(config, new OAuthHttp()) },
  };
}

export function createApplicationSQLiteConnections(
  options: ConnectionOptions<undefined> & { db: Database; sourceRoots: () => string[] },
) {
  const secrets = new CredentialRepository(options.db);
  const accountRecords = new SocialAccountRepository(options.db);
  const attempts = new OAuthAttempts(options.db);
  const key = connectionKey(
    options.stateRoot,
    { count: () => secrets.count() + accountRecords.encryptedCount() + attempts.encryptedCount() },
    options.env,
  );
  return createPublicationConnections({
    ...connectionRuntime(options, key, () =>
      protectedConnectionRoots(options.stateRoot, key.path, options.sourceRoots()),
    ),
    openRecords: () => new ConnectionRepository(options.db),
    secrets,
    accountRecords,
    accountTransactions: { transaction: (work) => options.db.transaction(work).immediate() },
    attempts,
    requireProject: options.requireProject,
  });
}

export async function createApplicationMySQLConnections(
  options: ConnectionOptions & { storage: ConnectionPersistence; sourceRoots: () => string[] | Promise<string[]> },
) {
  const key = mysqlConnectionKey(options.stateRoot, options.storage, options.env);
  await key.ready();
  return createMySQLPublicationConnections({
    ...connectionRuntime(options, key, () =>
      mapMetadata(options.sourceRoots(), (roots) => protectedConnectionRoots(options.stateRoot, key.path, roots)),
    ),
    storage: options.storage,
    requireProject: options.requireProject,
  });
}
