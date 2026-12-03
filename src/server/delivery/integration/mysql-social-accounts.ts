import type { AsyncStore } from "../../../shared/async-store.js";
import type { SocialAccount } from "../../../shared/connections/accounts.js";
import type { AccountTokens } from "../../connections/accounts/tokens.js";
import type { SocialAccounts } from "../social/ports.js";
import { socialAccounts } from "./social-accounts.js";

export function mysqlSocialAccounts(
  accounts: { detail(owner: string, id: string): Promise<SocialAccount> },
  tokens: Pick<AccountTokens<"async">, "access">,
): AsyncStore<SocialAccounts> {
  return socialAccounts({ detail: async (owner, id) => accounts.detail(owner, id) }, tokens);
}
