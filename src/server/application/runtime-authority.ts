import type { AuthState } from "../auth/state.js";
import { localRequestIdentity } from "../auth/users/identity.js";
import { localAdministratorIdentity, type LocalAccounts } from "../auth/users/service.js";
import { ConnectionError } from "../connections/errors.js";
import type { RouteContext } from "../http/router.js";

type RuntimeRequest = Pick<RouteContext, "req" | "idaasSession">;

/** Request identities are authenticated at ingress. Durable owners must still have a current local identity. */
export function createRuntimeAuthority(
  auth: Pick<AuthState, "administrator">,
  accounts: Pick<LocalAccounts, "runtimeAccount"> | null,
  resolveOwner: (context: RuntimeRequest) => string,
) {
  function isInstallationOwner(owner: string) {
    return localAdministratorIdentity(auth)?.owner === owner;
  }

  return {
    isInstallationOwner,
    forRequest(context: RuntimeRequest) {
      if (context.idaasSession) return { owner: resolveOwner(context), administrator: false };
      const identity = localRequestIdentity(context.req);
      if (!identity) throw new ConnectionError("identityRequired", 403);
      return { owner: identity.owner, administrator: identity.role === "admin" };
    },
    async forStoredOwner(owner: string) {
      const account = await accounts?.runtimeAccount(owner);
      if (account) return account.enabled ? { owner, administrator: account.role === "admin" } : null;
      return isInstallationOwner(owner) ? { owner, administrator: true } : null;
    },
  };
}
