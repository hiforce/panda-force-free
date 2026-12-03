import type { SocialAccount } from "../../../shared/connections/accounts.js";
import { isMetadataPending } from "../../../shared/async-value.js";
import type { AwaitableStore } from "../../../shared/async-store.js";
import type { CredentialStore } from "../credentials/ports.js";
import { CredentialError } from "../../security/crypto/errors.js";
import { tokenBinding } from "./account-state.js";

type CredentialRead = Pick<CredentialStore, "get">;
type AwaitableCredentialRead = AwaitableStore<CredentialRead>;

/** A public projection of refresh health. The selected store keeps its synchronous or async read contract. */
export function accountAuthorizationView(owner: string, account: SocialAccount, secrets: CredentialRead): SocialAccount;
export function accountAuthorizationView(
  owner: string,
  account: SocialAccount,
  secrets: AwaitableCredentialRead,
): SocialAccount | Promise<SocialAccount>;
export function accountAuthorizationView(
  owner: string,
  account: SocialAccount,
  secrets: AwaitableCredentialRead,
): SocialAccount | Promise<SocialAccount> {
  const grant = account.grant;
  if (!account.enabled || !account.account || !grant) return { ...account, authorizationState: "unconnected" };

  const revision = grant.credentialRevision;
  function read({ metadata }: ReturnType<CredentialRead["get"]>): SocialAccount {
    const authorizationState =
      metadata.revision !== revision || metadata.refreshState === "uncertain"
        ? "reauthorizationRequired"
        : metadata.refreshState === "pending"
          ? "refreshing"
          : "ready";
    return { ...account, authorizationState };
  }
  function failed(error: unknown): SocialAccount {
    if (!(error instanceof CredentialError) || !["credentialMissing", "unreadableCredential"].includes(error.code))
      throw error;
    return { ...account, authorizationState: "reauthorizationRequired" };
  }

  try {
    const value = secrets.get(tokenBinding(owner, account));
    return isMetadataPending(value) ? value.then(read, failed) : read(value);
  } catch (error) {
    return failed(error);
  }
}
