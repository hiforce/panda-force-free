import type { SocialAccount } from "../../../shared/connections/accounts.js";
import type { SecretEnvelope } from "../credentials/ports.js";
import type { AccountTokenTarget } from "./token-port.js";
import type { OAuthProvider, OAuthTokens } from "../oauth/ports.js";

export interface AccountApplication {
  clientId: string;
  clientSecret?: string;
  callbackUrl: string;
}
/** Provider factories validate application configuration without contacting the platform. */
export type AccountProviderFactory = (configuration: AccountApplication) => OAuthProvider;

export interface StoredSocialAccount {
  ownerId: string;
  configurationId: string;
  configuration: string;
  secret: SecretEnvelope;
  connection: SocialAccount;
  credentialRevision: number;
}

export interface SocialAccountRecords {
  encryptedCount(): number;
  get(owner: string, id: string): StoredSocialAccount;
  list(owner: string, project: string): SocialAccount[];
  create(value: StoredSocialAccount): SocialAccount;
  rotate(
    target: AccountTokenTarget,
    grant: Pick<OAuthTokens, "expiresAt" | "scopes">,
    persist: () => { revision: number },
  ): void;
  change(
    owner: string,
    id: string,
    version: number,
    mutate: (current: StoredSocialAccount) => StoredSocialAccount,
  ): SocialAccount;
}
