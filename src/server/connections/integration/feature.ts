import type { SocialAccountRecords } from "../accounts/ports.js";
import type { StorageTransaction } from "../../../shared/storage/session.js";
import { SocialAccountService } from "../accounts/service.js";
import { AccountTokens } from "../accounts/tokens.js";
import { SftpHostTrust } from "../adapters/sftp-trust.js";
import type { CredentialStore } from "../credentials/ports.js";
import type { OAuthAttemptRecords } from "../oauth/ports.js";
import { OAuthConsent } from "../oauth/service.js";
import type { ConnectionRecords } from "../record-port.js";
import { ConnectionSecretService } from "../secret-service.js";
import { ConnectionService } from "../service.js";
import { publicationConnectionRegistry, type PublicationConnectionRuntime } from "./runtime.js";

export function createPublicationConnections(
  options: PublicationConnectionRuntime & {
    openRecords: () => ConnectionRecords;
    secrets: CredentialStore;
    accountRecords: SocialAccountRecords;
    accountTransactions: StorageTransaction<"sync">;
    attempts: OAuthAttemptRecords;
    requireProject: (id: string) => undefined;
  },
) {
  const { secrets, accountRecords, attempts, targets, sites, cipher, providers, requireProject } = options;
  const accounts = new SocialAccountService(
    "sync",
    options.accountTransactions,
    accountRecords,
    secrets,
    cipher,
    providers,
    (_owner, project) => requireProject(project),
  );
  const consent = new OAuthConsent(attempts, cipher, accounts);
  const accountTokens = new AccountTokens(accounts, secrets, cipher);
  let credentials: ConnectionSecretService;
  const registry = publicationConnectionRegistry(options, {
    read: (owner, connection) => credentials.read(owner, connection),
  });
  const repository = options.openRecords();
  const connections = new ConnectionService(repository, registry, requireProject);
  credentials = new ConnectionSecretService(
    {
      owned: (owner, id) => connections.owned(owner, id),
      load: (binding) => secrets.get(binding),
      commit: ({ binding, version, priorRevision, envelope }) => {
        connections.owned(binding.ownerId, binding.connectionId);
        return repository.changeCredential(binding.ownerId, binding.connectionId, version, () => {
          connections.owned(binding.ownerId, binding.connectionId);
          return secrets.put(binding, priorRevision, envelope);
        });
      },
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
    trust: new SftpHostTrust(connections, repository),
  };
}
