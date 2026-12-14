import type { Translate } from "../../shared/i18n/messages.js";
import { escapeHtml as e } from "../../shared/html.js";
import { setMessageHtml } from "../i18n/index.js";
import { connectorApi, SystemConnectorApiError } from "../workspace-tools/connector-api.js";

export async function mountGitAccess(host: HTMLElement, t: Translate, signal: AbortSignal) {
  const panel = host.querySelector<HTMLElement>("[data-git-access]")!;
  const active = () => !signal.aborted && host.contains(panel);
  const button = (name: string, text: string) =>
    `<button class="wb-button" type="button" data-git-${name}>${e(text)}</button>`;
  const title = `<h2>${e(t("connectors.gitAccessTitle"))}</h2>`;
  const retry = button("reload", t("common.retry"));
  const reload = () => void mountGitAccess(host, t, signal);
  setMessageHtml(panel, title + `<p>${e(t("common.loading"))}</p>`);
  try {
    let state = await connectorApi.gitAccess(signal);
    if (!active()) return;
    setMessageHtml(
      panel,
      title +
        `<p>${e(t(state.managed ? "connectors.gitManaged" : "connectors.gitModeHint"))}</p>
 <div class="sc-grid"><label class="wb-field">${e(t("connectors.gitMode"))}
 <select data-git-mode><option value="strict">${e(t("connectors.gitStrict"))}</option><option value="public">${e(t("connectors.gitPublic"))}</option><option value="private">${e(t("connectors.gitPrivate"))}</option></select></label>
 <label class="wb-field" data-git-limit>${e(t("connectors.gitPorts"))}<input data-git-ports placeholder="22, 443, 2222" /></label></div>
 <label class="wb-field">${e(t("connectors.gitTrusted"))}<textarea data-git-trusted rows="4" placeholder="git.example.com:2222" spellcheck="false"></textarea></label>
 <div class="sc-line">${state.managed ? "" : button("save", t("common.save"))}<span role="status" data-git-result></span></div>`,
    );
    const mode = panel.querySelector<HTMLSelectElement>("[data-git-mode]")!,
      ports = panel.querySelector<HTMLInputElement>("[data-git-ports]")!,
      trusted = panel.querySelector<HTMLTextAreaElement>("[data-git-trusted]")!,
      notice = panel.querySelector<HTMLElement>("[data-git-result]")!;
    mode.value = state.mode;
    ports.value = state.ports.join(", ");
    trusted.value = state.trusted.join("\n");
    const sync = () => {
      panel.querySelector<HTMLElement>("[data-git-limit]")!.hidden = mode.value === "strict";
      notice.textContent = "";
    };
    mode.onchange = sync;
    ports.oninput = trusted.oninput = sync;
    sync();
    function disable(value: boolean) {
      mode.disabled = ports.disabled = trusted.disabled = value;
    }
    if (state.managed) {
      disable(true);
      return;
    }
    const save = panel.querySelector<HTMLButtonElement>("[data-git-save]")!;
    save.onclick = async () => {
      const raw = ports.value.trim();
      const values = raw ? raw.split(/[,，\s]+/) : [];
      if (mode.value !== "strict" && values.some((s) => !/^\d{1,5}$/.test(s) || Number(s) < 1 || Number(s) > 65535)) {
        notice.textContent = t("connectors.gitInvalid");
        return;
      }
      if (!window.confirm(t(mode.value === "private" ? "connectors.gitPrivateWarning" : "settings.securityReview")))
        return;
      disable(true);
      save.disabled = true;
      notice.textContent = t("common.loading");
      try {
        state = await connectorApi.saveGitAccess(
          {
            ...state,
            mode: mode.value as typeof state.mode,
            ports: mode.value === "strict" ? [] : values.map(Number),
            trusted: trusted.value.trim().split(/\s+/).filter(Boolean),
          },
          signal,
        );
        if (active()) {
          ports.value = state.ports.join(", ");
          trusted.value = state.trusted.join("\n");
          notice.textContent = t("settings.securitySaved");
        }
      } catch (error) {
        if (active()) {
          const conflict = error instanceof SystemConnectorApiError && error.messageId === "connectors.errorConflict";
          if (conflict) {
            setMessageHtml(notice, e(t("connectors.errorConflict")) + retry);
            notice.querySelector("button")!.onclick = reload;
          } else
            notice.textContent = t(
              error instanceof SystemConnectorApiError && error.messageId === "connectors.errorInvalidInput"
                ? "connectors.gitInvalid"
                : "settings.securityError",
            );
        }
      } finally {
        disable(false);
        save.disabled = false;
      }
    };
  } catch {
    if (active()) {
      setMessageHtml(panel, title + e(t("settings.securityError")) + retry);
      panel.querySelector("button")!.onclick = reload;
    }
  }
}
