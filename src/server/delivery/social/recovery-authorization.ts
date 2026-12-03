import { mapMetadata, type MetadataStore } from "../../../shared/async-value.js";
import type { SocialTarget } from "../../../shared/delivery/social.js";
import type { AsyncSocialGuard } from "./async-ports.js";
import type { SocialAccounts } from "./ports.js";
import { requireSynchronousPublicationValue } from "../synchronous-guard.js";

export type RecoveryAccounts = MetadataStore<SocialAccounts>;
export type RecoveryStorageMode = "sync" | "async";

/** The same recheck runs before and inside the receipt or successor transaction. */
export function recoveryAuthorization(
  mode: RecoveryStorageMode,
  accounts: RecoveryAccounts,
  source: AsyncSocialGuard,
  owner: string,
  target: SocialTarget,
  purpose?: "media",
): AsyncSocialGuard {
  if (mode === "async") return () => mapMetadata(source(), () => accounts.assert(owner, target, purpose));
  return () => {
    requireSynchronousPublicationValue(source());
    requireSynchronousPublicationValue(accounts.assert(owner, target, purpose));
  };
}
