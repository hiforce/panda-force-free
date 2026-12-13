import type { Translate } from "../../shared/i18n/messages.js";
import { messageHtml, setMessageHtml } from "../i18n/index.js";
import { connectorApi, SystemConnectorApiError } from "./connector-api.js";

export function mountContainerKey(host: HTMLElement, t: Translate, changed?: (fingerprint: string) => void) {
  const lifetime = new AbortController();
  const signal = lifetime.signal;
  setMessageHtml(
    host,
    `<div class="git-public-key wb-form">
 <p class="wb-help" data-key-help>${messageHtml("connectors.keyHelp", {}, t)}</p>
 <div data-key-detail hidden>
 <details><summary>${messageHtml("connectors.publicKey", {}, t)}</summary><div class="wb-field"><textarea rows="4" readonly spellcheck="false" data-i18n-ignore></textarea></div></details>
 <p class="wb-help">${messageHtml("connectors.keyFingerprint", {}, t)} <code data-i18n-ignore></code></p></div>
 <div><button type="button" class="wb-button primary" data-key-action hidden></button></div>
 <span role="status" aria-live="polite"></span></div>`,
  );
  const detail = host.querySelector<HTMLElement>("[data-key-detail]")!,
    value = host.querySelector("textarea")!,
    action = host.querySelector("button")!,
    status = host.querySelector("[role=status]")!;
  const disclosure = detail.querySelector("details")!;
  disclosure.open = !changed;
  value.setAttribute("aria-label", t("connectors.publicKey"));
  async function load(create = false) {
    action.disabled = true;
    status.textContent = t("common.loading");
    try {
      const { key } = await connectorApi.containerKey(create, signal);
      if (signal.aborted) return;
      if (!key) {
        status.textContent = t("connectors.keyMissing");
        action.textContent = t("connectors.generateKey");
        action.onclick = () => void load(true);
        return;
      }
      detail.hidden = false;
      const help = host.querySelector<HTMLElement>("[data-key-help]")!;
      help.hidden = !!changed && !key.hostAgent;
      if (key.hostAgent) help.textContent = t("connectors.hostAgentHelp");
      value.value = key.publicKey;
      detail.querySelector("code")!.textContent = key.fingerprint;
      status.textContent = "";
      action.textContent = t("connectors.copyKey");
      action.onclick = async () => {
        try {
          await navigator.clipboard.writeText(key.publicKey);
          status.textContent = t("common.copied");
        } catch {
          disclosure.open = true;
          value.focus();
          value.select();
          status.textContent = t("connectors.keyCopyManual");
        }
      };
      changed?.(key.fingerprint);
    } catch (error) {
      if (signal.aborted) return;
      status.textContent = t(
        error instanceof SystemConnectorApiError ? error.messageId : "connectors.errorUnavailable",
      );
      action.textContent = t("common.retry");
      action.onclick = () => void load();
    } finally {
      if (!signal.aborted) {
        action.disabled = false;
        action.hidden = false;
      }
    }
  }
  void load();
  return () => {
    lifetime.abort();
    host.replaceChildren();
  };
}

export function createContainerKeySettings(t: Translate) {
  let release: (() => void) | undefined;
  return {
    show(host: HTMLElement) {
      release?.();
      release = mountContainerKey(host, t);
    },
    hide() {
      release?.();
      release = undefined;
    },
  };
}
