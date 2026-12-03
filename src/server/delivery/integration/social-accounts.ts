import type { AsyncStore, AwaitableStore } from "../../../shared/async-store.js";
import { mapMetadata } from "../../../shared/async-value.js";
import type { SocialAccount } from "../../../shared/connections/accounts.js";
import type { SocialTarget } from "../../../shared/delivery/social.js";
import type { AccountTokens } from "../../connections/accounts/tokens.js";
import { DeliveryError } from "../errors.js";
import type { SocialAccounts } from "../social/ports.js";

type AccountDetails<T> = { detail(owner: string, id: string): T };
type TokenAccess = Pick<AccountTokens, "access">;
const scopes = ["tweet.read", "tweet.write", "users.read"];

function authorizedTarget(account: SocialAccount, id: string): SocialTarget {
  const grant = account.grant;
  if (
    !account.enabled ||
    !account.account ||
    !grant ||
    account.authorizationState === "reauthorizationRequired" ||
    account.authorizationState === "refreshing" ||
    scopes.some((scope) => !grant.scopes.includes(scope))
  )
    throw new DeliveryError("authorizationRequired", 409);
  return {
    id,
    projectId: account.projectId,
    version: account.version,
    accountId: account.account.id,
    username: account.account.username,
  };
}

function requireBoundTarget(current: SocialTarget, expected: SocialTarget) {
  if (
    current.projectId !== expected.projectId ||
    current.version !== expected.version ||
    current.accountId !== expected.accountId
  )
    throw new DeliveryError("authorizationChanged", 409);
}

function requireMediaScope(account: SocialAccount) {
  if (!account.grant?.scopes.includes("media.write")) throw new DeliveryError("authorizationRequired", 409);
}

export function socialAccounts(
  accounts: AccountDetails<Promise<SocialAccount>>,
  tokens: TokenAccess,
): AsyncStore<SocialAccounts>;
export function socialAccounts(accounts: AccountDetails<SocialAccount>, tokens: TokenAccess): SocialAccounts;
export function socialAccounts(
  accounts: AccountDetails<SocialAccount | Promise<SocialAccount>>,
  tokens: TokenAccess,
): AwaitableStore<SocialAccounts> {
  const target = (owner: string, id: string) =>
    mapMetadata(accounts.detail(owner, id), (account) => authorizedTarget(account, id));
  const assert = (owner: string, expected: SocialTarget, purpose?: "media") =>
    mapMetadata(target(owner, expected.id), (current) => {
      requireBoundTarget(current, expected);
      if (purpose === "media") return mapMetadata(accounts.detail(owner, expected.id), requireMediaScope);
    });
  return {
    target,
    assert,
    async access(owner, expected, purpose) {
      const current = assert(owner, expected, purpose);
      if (current !== undefined) await current;
      try {
        return await tokens.access(
          owner,
          expected.id,
          expected.version,
          purpose === "media" ? [...scopes, "media.write"] : scopes,
        );
      } catch {
        throw new DeliveryError("authorizationRequired", 409);
      }
    },
  };
}
