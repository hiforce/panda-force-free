import { withGitApproval } from "../workspace-tools/git-access.js";
import { confirmAction } from "../ui/confirmation-dialog.js";
import { connectorApi, SystemConnectorApiError } from "../workspace-tools/connector-api.js";

/** Only an explicitly trusted SSH repository may acquire a scoped connector. */
export async function connectContainerRepository(repository: string, fingerprint: string, signal: AbortSignal) {
  if (!/^(ssh:\/\/|[\w.-]+@)/.test(repository)) throw new SystemConnectorApiError("connectors.errorGitAddress");
  const { connections } = await connectorApi.catalog(signal);
  const existing = connections.find(
    (c) =>
      c.typeId === "git-repository" &&
      c.settings.repository === repository &&
      c.settings.method === "ssh" &&
      c.containerKeyFingerprint === fingerprint &&
      !c.settings.repositoryScope,
  );
  if (existing && !existing.enabled) throw new SystemConnectorApiError("connectors.errorDisabled");
  if (existing?.verification === "verified") return existing.id;
  const observed = await withGitApproval(repository, signal, () => connectorApi.observeHost(repository, signal));
  const changed = existing && existing.settings.fingerprint !== observed.fingerprint;
  if (
    !(await confirmAction({
      title: "connectors.reviewHostKey",
      message: "connectors.hostKeyObserved",
      values: { repository, fingerprint: observed.fingerprint },
      detailMessage: changed ? "connectors.hostKeyChanged" : "connectors.hostKeyTrustHint",
      detailValues: changed ? { fingerprint: existing.settings.fingerprint } : undefined,
      confirmText: "connectors.trustHostKey",
      confirmTone: changed ? "danger" : "primary",
      signal,
    })) ||
    signal.aborted
  )
    return;
  const item =
    existing && !changed
      ? existing
      : await connectorApi.save(
          {
            id: existing?.id ?? crypto.randomUUID(),
            revision: existing?.revision ?? 0,
            typeId: "git-repository",
            enabled: true,
            name: existing?.name ?? ("SSH · " + repository).slice(0, 120),
            settings: { method: "ssh", repository, ...observed },
            containerKeyFingerprint: fingerprint,
          },
          signal,
        );
  const tested = await connectorApi.test(item, signal);
  if (tested.verification !== "verified") throw new SystemConnectorApiError("connectors.testFailed");
  return tested.id;
}
