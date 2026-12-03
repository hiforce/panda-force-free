import type { SocialAccountRecords } from "./accounts/ports.js";
import type { AsyncPublicationStore } from "./async-ports.js";
import type { CredentialStore } from "./credentials/ports.js";
import type { OAuthAttemptRecords } from "./oauth/ports.js";
import type { ConnectionRecords } from "./record-port.js";
/** These facets share one native transaction context; callers never replace or copy the external master-key file. */
export interface ConnectionPersistence {
  records: AsyncPublicationStore<ConnectionRecords>;
  secrets: AsyncPublicationStore<CredentialStore>;
  accounts: AsyncPublicationStore<SocialAccountRecords>;
  attempts: AsyncPublicationStore<OAuthAttemptRecords>;
  transaction<T>(work: () => T | Promise<T>): Promise<T>;
}
