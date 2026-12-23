import { withGitApproval } from "../workspace-tools/git-access.js";
import { confirmAction } from "../ui/confirmation-dialog.js";
import { connectorApi, SystemConnectorApiError } from "../workspace-tools/connector-api.js";

/** Only the public server pin and local key fingerprint accompany the repository. */
export async function connectContainerRepository(repository: string, fingerprint: string, signal: AbortSignal) {
  if (!/^(ssh:\/\/|[\w.-]+@)/.test(repository)) throw new SystemConnectorApiError("connectors.errorGitAddress");
  const observed = await withGitApproval(repository, signal, () => connectorApi.observeHost(repository, signal));

  if (
    !(await confirmAction({
      title: "connectors.reviewHostKey",
      message: "connectors.hostKeyObserved",
      values: { repository, fingerprint: observed.fingerprint },
      detailMessage: "connectors.hostKeyTrustHint",
      confirmText: "connectors.trustHostKey",
      confirmTone: "primary",
      signal,
    })) ||
    signal.aborted
  )
    return;
  return { ...observed, identityPin: fingerprint };
}
