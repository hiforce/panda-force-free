import { withGitApproval } from "../workspace-tools/git-access.js";
import type { ConnectorTypeView, ConnectorView } from "../../shared/connectors/contracts.js";
import type { Translate } from "../../shared/i18n/messages.js";
import { requireElement } from "../core/dom.js";
import { localizeText } from "../i18n/index.js";
import { confirmAction } from "../ui/confirmation-dialog.js";
import { connectorApi, SystemConnectorApiError } from "./connector-api.js";

type ConnectorControl = (field: string) => HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement | null;

/** Owns SSH host observation, explicit trust and stale-response fencing within one editor lifetime. */
export function createConnectorHostTrust(options: {
  form: HTMLFormElement;
  control: ConnectorControl;
  type(): ConnectorTypeView;
  busy(): boolean;
  closed(): boolean;
  changed(): void;
  signal: AbortSignal;
  t: Translate;
  existing?: ConnectorView;
  replace: HTMLInputElement | null;
}) {
  const { form, control, t, existing, replace } = options;
  const hostAction = requireElement("[data-connector-host-key-action]", form);
  const hostButton = requireElement("[data-connector-observe-host]", form) as HTMLButtonElement;
  const hostObservation = requireElement("[data-connector-host-observation]", form);
  let observing = false;
  const savedHost =
    existing?.settings.method === "ssh" && existing.settings.hostKey && existing.settings.fingerprint
      ? {
          repository: existing.settings.repository!,
          hostKey: existing.settings.hostKey,
          fingerprint: existing.settings.fingerprint,
        }
      : undefined;
  let approvedHost = savedHost;

  function sync() {
    hostAction.hidden = !options.type().actions?.includes("observe-ssh-host-key") || control("method")?.value !== "ssh";
    hostButton.disabled = options.busy() || observing;
    if (!hostAction.hidden) {
      const publicKey = control("hostKey"),
        fingerprint = control("fingerprint");
      if (publicKey) publicKey.value = approvedHost?.hostKey ?? "";
      if (fingerprint) fingerprint.value = approvedHost?.fingerprint ?? "";
    }
  }
  function relevantRepository(repository: string, sourceType: string) {
    return (
      !options.closed() &&
      options.type().id === sourceType &&
      control("repository")?.value === repository &&
      !hostAction.hidden
    );
  }
  async function approveHost(): Promise<boolean> {
    if (options.closed() || options.busy() || observing || hostAction.hidden) return false;
    const repository = control("repository")?.value;
    if (!repository) {
      localizeText(hostObservation, "connectors.errorInvalidInput", undefined, t);
      hostObservation.hidden = false;
      return false;
    }
    const sourceType = options.type().id;
    observing = true;
    options.changed();
    localizeText(hostObservation, "connectors.hostKeyLoading", undefined, t);
    hostObservation.hidden = false;
    try {
      const observed = await withGitApproval(repository, options.signal, () =>
        connectorApi.observeHost(repository, options.signal),
      );
      if (!relevantRepository(repository, sourceType)) return false;
      const previous = approvedHost?.repository === repository ? approvedHost : undefined;
      const changed = previous && previous.fingerprint !== observed.fingerprint;
      // A new or changed fingerprint needs a deliberate trust decision, but never manual copying.
      const accepted =
        previous?.fingerprint === observed.fingerprint ||
        (await confirmAction({
          title: "connectors.reviewHostKey",
          message: "connectors.hostKeyObserved",
          values: { repository, fingerprint: observed.fingerprint },
          detailMessage: changed ? "connectors.hostKeyChanged" : "connectors.hostKeyTrustHint",
          detailValues: changed ? { fingerprint: previous.fingerprint } : undefined,
          confirmText: "connectors.trustHostKey",
          confirmTone: changed ? "danger" : "primary",
          signal: options.signal,
          returnFocus: hostButton,
        }));
      if (!accepted || !relevantRepository(repository, sourceType)) {
        hostObservation.hidden = true;
        return false;
      }
      approvedHost = { repository, ...observed };
      localizeText(hostObservation, "connectors.hostKeyConfirmed", undefined, t);
      if (existing && existing.settings.fingerprint !== observed.fingerprint && replace) replace.checked = true;
      return true;
    } catch (error) {
      if (!options.closed())
        localizeText(
          hostObservation,
          error instanceof SystemConnectorApiError ? error.messageId : "connectors.errorUnavailable",
          undefined,
          t,
        );
      return false;
    } finally {
      observing = false;
      if (!options.closed()) options.changed();
    }
  }
  hostButton.addEventListener("click", () => void approveHost());
  form.addEventListener("input", (event) => {
    if (event.target === control("repository") || event.target === control("method")) {
      const repository = control("repository")?.value;
      if (approvedHost?.repository !== repository || control("method")?.value !== "ssh")
        approvedHost =
          savedHost?.repository === repository && control("method")?.value === "ssh" ? savedHost : undefined;
      hostObservation.hidden = true;
      options.changed();
    }
  });
  return {
    sync,
    active: () => !hostAction.hidden,
    observing: () => observing,
    requiresApproval: () =>
      !hostAction.hidden && (!approvedHost || approvedHost.repository !== control("repository")?.value),
    approve: approveHost,
    reset: () => {
      approvedHost = undefined;
    },
    hideStatus: () => {
      hostObservation.hidden = true;
    },
  };
}
