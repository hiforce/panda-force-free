import type { SocialAccount } from "../../shared/connections/accounts.js";
import type { WorkflowRecord } from "../../shared/delivery/workflow.js";
import { escapeHtml as escape } from "../../shared/html.js";
import type { Translate } from "../../shared/i18n/messages.js";
import { findElement, requireElement } from "../core/dom.js";
import { errorText, isMessageId, messageHtml, setMessageHtml } from "../i18n/index.js";
import { recoveryDisabled } from "./recovery-controls.js";
import { history, plan, socialFrame } from "./views.js";

export class SocialPublicationView {
  private listSignature = "";
  private planSignature = "";

  constructor(
    private readonly dialog: HTMLDialogElement,
    private readonly t: Translate,
    title: string,
  ) {
    setMessageHtml(dialog, socialFrame(t, title));
  }

  get accountSettings() {
    return requireElement("section#socialAccountSettings", this.dialog);
  }

  get target() {
    return requireElement("select#socialTarget", this.dialog);
  }

  get acceptsSubmission() {
    return Boolean(
      findElement("input#socialAcceptCosts", this.dialog)?.checked &&
      findElement("input#socialAcceptEligibility", this.dialog)?.checked,
    );
  }

  notice(text: string) {
    const node = requireElement("#socialNotice", this.dialog);
    node.textContent = text;
    node.hidden = !text;
  }

  showAccounts(visible: boolean) {
    this.accountSettings.hidden = !visible;
    requireElement("section#socialWorkspace", this.dialog).hidden = visible;
  }

  syncControls(busy: boolean) {
    const settings = !this.accountSettings.hidden;
    const target = this.target;
    const acceptsSubmission = this.acceptsSubmission;
    requireElement('button[data-social-action="back"]', this.dialog).hidden = !settings;
    requireElement('button[data-social-action="accounts"]', this.dialog).hidden = settings;
    for (const element of this.dialog.querySelectorAll<HTMLButtonElement>("button[data-social-action]")) {
      const { socialAction: action = "" } = element.dataset;
      element.disabled =
        action !== "close" &&
        (busy ||
          recoveryDisabled(action, element) ||
          (action === "prepare" && !target.value) ||
          (action === "submit" && !acceptsSubmission));
    }
    target.disabled = busy;
  }

  draw(records: readonly WorkflowRecord[], selected: string, record: WorkflowRecord | undefined) {
    const listSignature = JSON.stringify({ records, selected });
    if (listSignature !== this.listSignature) {
      this.listSignature = listSignature;
      const node = requireElement("#socialHistory", this.dialog);
      const top = node.scrollTop;
      setMessageHtml(node, history(this.t, records, selected));
      node.scrollTop = top;
    }
    const planSignature = JSON.stringify([record, record ? record.plan.expiresAt <= Date.now() : false]);
    if (planSignature === this.planSignature) return;
    this.planSignature = planSignature;
    const host = requireElement("#socialPlan", this.dialog);
    setMessageHtml(host, record ? plan(this.t, record) : `<p>${messageHtml("social.empty", {}, this.t)}</p>`);
    if (record?.error) {
      const messageId = `social.${record.error}`;
      requireElement("#socialJobError", host).textContent = errorText(
        { messageId: isMessageId(messageId) ? messageId : `delivery.${record.error}` },
        this.t,
        "delivery.deliveryFailed",
      );
    }
  }

  accounts(accounts: readonly SocialAccount[]) {
    const target = this.target;
    const previous = target.value;
    const choices = accounts.filter(
      ({ enabled, account, grant, authorizationState }) =>
        enabled &&
        account &&
        grant &&
        authorizationState !== "refreshing" &&
        authorizationState !== "reauthorizationRequired",
    );
    setMessageHtml(
      target,
      `<option value="" data-pf-message="social.chooseAccount">${escape(this.t("social.chooseAccount"))}</option>` +
        choices
          .map(
            ({ id, name, account }) =>
              `<option data-i18n-ignore value="${escape(id)}">${escape(name)} · @${escape(account!.username)}</option>`,
          )
          .join(""),
    );
    if (choices.some(({ id }) => id === previous)) target.value = previous;
    else if (choices.length === 1) target.value = choices[0]!.id;
    requireElement("#socialNoAccounts", this.dialog).hidden = choices.length > 0;
  }
}
