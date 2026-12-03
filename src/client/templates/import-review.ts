import type { Translate } from "../../shared/i18n/messages.js";
import { escapeHtml as e } from "../../shared/html.js";
import { setMessageHtml } from "../i18n/index.js";

import { paintTemplateImportNotice, TemplateImportSession } from "./import-session.js";
import type { TemplateImportCandidate, ReviewedTemplateImport } from "./import-ports.js";

/** All import transports share selection, explicit approval and retry identity; the server remains the registry authority. */
export function createTemplateImportReview(
  t: Translate,
  host: HTMLElement,
  changed: () => void,
  onBusy: (busy: boolean) => void = () => {},
) {
  let candidate: TemplateImportCandidate | null = null;
  host.classList.add("template-review-host");
  const get = <T extends HTMLElement>(selector: string) => host.querySelector<T>(selector)!;
  const selected = () =>
    [...host.querySelectorAll<HTMLInputElement>("[data-template-export]:checked")].map((input) => input.value);
  const notice = (text: string, failed = false) => paintTemplateImportNotice(host, "data-import-notice", text, failed);
  function controls(busy: boolean) {
    host.setAttribute("aria-busy", String(busy));
    onBusy(busy);
    for (const input of host.querySelectorAll<HTMLInputElement>("input"))
      input.disabled = busy || input.hasAttribute("data-template-unsupported");
    for (const button of host.querySelectorAll<HTMLButtonElement>("button"))
      button.disabled = busy || (button.dataset.importAction === "review" && !selected().length);
  }
  function reset() {
    session.reset();
    candidate = null;
    setMessageHtml(
      host,
      `<div data-import-choices></div><button type="button" class="wb-button" data-import-action="review" disabled>${e(t("templates.reviewSelection"))}</button><p role="status" data-import-notice></p><div data-import-approval></div>`,
    );
    controls(false);
  }
  const session = new TemplateImportSession<ReviewedTemplateImport>(t, {
    controls,
    notice,
    changed,
    errorMessage: "plugins.packageUnavailable",
    showApproval(approval) {
      setMessageHtml(get("[data-import-approval]"), approval.approval(t));
      get<HTMLFormElement>("form").onsubmit = (event) => {
        event.preventDefault();
        event.stopPropagation();
        void session.install((accepted, operationId) => accepted.install(operationId));
      };
    },
    clearApproval: () => get("[data-import-approval]").replaceChildren(),
  });
  host.onchange = (event) => {
    if (event.target instanceof Element && event.target.matches("[data-template-export]")) {
      session.clearApproval();
      controls(session.busy);
    }
  };
  host.onclick = (event) => {
    const button =
      event.target instanceof Element ? event.target.closest<HTMLButtonElement>('[data-import-action="review"]') : null;
    if (!button || button.disabled) return;
    const current = candidate;
    if (!current) return;
    void session.review(() => current.review(selected()));
  };
  reset();
  return {
    reset,
    load(loader: () => Promise<TemplateImportCandidate>) {
      reset();
      return session.load(loader, (value) => {
        candidate = value;
        setMessageHtml(
          get("[data-import-choices]"),
          `<fieldset><legend>${e(t("templates.chooseExports"))}</legend>${value.choices.map((item) => `<label><input type="checkbox" data-template-export value="${e(item.key)}" ${item.disabled ? "disabled data-template-unsupported" : "checked"}><span>${e(item.label)}</span></label>`).join("")}</fieldset>`,
        );
        notice(t("templates.reviewSelection"));
      });
    },
  };
}
