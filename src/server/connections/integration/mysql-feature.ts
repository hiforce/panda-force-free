import { SocialAccountService } from "../accounts/service.js";
import { AccountTokens } from "../accounts/tokens.js";
import { MySQLSftpHostTrust } from "../adapters/mysql-sftp-trust.js";
import { OAuthConsent } from "../oauth/service.js";
import type { ConnectionPersistence } from "../persistence.js";
import { ConnectionSecretService } from "../secret-service.js";
import { ConnectionService } from "../service.js";
import { publicationConnectionRegistry, type PublicationConnectionRuntime } from "./runtime.js";

export function createMySQLPublicationConnections(
  options: PublicationConnectionRuntime & {
    storage: ConnectionPersistence;
    requireProject: (id: string) => unknown;
  },
) {
  const { storage, targets, sites, cipher, providers, requireProject } = options;
  const accounts = new SocialAccountService(
    "async",
    { transaction: storage.transaction },
    storage.accounts,
    storage.secrets,
    cipher,
    providers,
    async (_owner, project) => {
      await requireProject(project);
    },
  );
  const consent = new OAuthConsent(storage.attempts, cipher, accounts, "async");
  const accountTokens = new AccountTokens(accounts, storage.secrets, cipher, undefined, "async");
  let credentials: ConnectionSecretService;
  const registry = publicationConnectionRegistry(options, {
    read: (owner, connection) => credentials.read(owner, connection),
  });
  const connections = new ConnectionService(storage.records, registry, requireProject, "async", storage.transaction);
  credentials = new ConnectionSecretService(
    {
      owned: (owner, id) => connections.owned(owner, id),
      load: (binding) => storage.secrets.get(binding),
      commit: ({ binding, version, priorRevision, envelope }) =>
        storage.records.changeCredential(binding.ownerId, binding.connectionId, version, async () => {
          await connections.owned(binding.ownerId, binding.connectionId);
          return storage.secrets.put(binding, priorRevision, envelope);
        }),
    },
    registry,
    cipher,
  );
  return {
    accounts,
    accountTokens,
    consent,
    connections,
    credentials,
    targets,
    sites,
    trust: new MySQLSftpHostTrust(connections, storage.records, storage.transaction),
  };
}
