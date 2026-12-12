import { mountDevices } from "../login-security/devices.js";
import type { MessageId, Translate } from "../../shared/i18n/messages.js";
import { escapeHtml as e } from "../../shared/html.js";
import { messageHtml as h, setMessageHtml } from "../i18n/index.js";

export interface Member {
  id: string;
  email?: string;
  username?: string;
  role: "admin" | "member";
  enabled: boolean;
  activated?: boolean;
  installation?: boolean;
  revision: number;
  invitation?: { state: "pending" | "sending" | "sent" | "failed" };
}
export interface Self {
  id: string;
  username: string;
  email: string | null;
  role: "admin" | "member";
  smtpConfigured: boolean;
  pending?: Member | null;
}
export interface Mail {
  revision: number;
  configured: boolean;
  host?: string;
  port?: number;
  security?: string;
  username?: string;
  passwordSet?: boolean;
  from?: string;
  publicUrl?: string;
  ca?: string;
}

interface SettingsActions {
  retry(): void;
  resetPassword(): void;
  invite(fields: FormData, accepted: () => void): void;
  bindEmail(fields: FormData): void;
  saveMail(fields: FormData, accepted: () => void): void;
  updateMember(id: string, change: { role: string } | { toggle: true } | { resend: true }): void;
}

export function createUsersSettingsView(
  t: Translate,
  host: HTMLElement,
  signal: AbortSignal,
  actions: SettingsActions,
) {
  const get = <T extends HTMLElement>(selector: string) => host.querySelector<T>(selector);
  const copy = (id: MessageId) => h(id, {}, t);
  const field = (id: MessageId, name: string, type = "text", value = "", required = true) =>
    `<label class="wb-field"><span>${copy(id)}</span><input name="${name}" type="${type}" value="${e(value)}" ${required ? "required" : ""} ${type === "password" ? 'autocomplete="new-password"' : ""}></label>`;
  const notice = (message: string, retry = false) => {
    const target = get("[data-users-notice]");
    if (target) target.textContent = message;
    const button = get<HTMLButtonElement>("[data-users-retry]");
    if (button) button.hidden = !retry;
  };
  function controls(busy: boolean, waiting: boolean, smtpConfigured: boolean, rendered: boolean) {
    host.setAttribute("aria-busy", String(busy || (!rendered && waiting)));
    const retry = get<HTMLButtonElement>("[data-users-retry]");
    if (retry) retry.disabled = busy || waiting;
    for (const item of host.querySelectorAll<HTMLFieldSetElement>("fieldset")) item.disabled = busy;
    for (const button of host.querySelectorAll<HTMLButtonElement>("[data-requires-smtp]"))
      button.disabled = busy || !smtpConfigured;
  }
  function paintMembers(self: Self, members: readonly Member[]) {
    const target = get("[data-users-list]");
    if (target) setMessageHtml(target, members.map((member) => memberMarkup(copy, self.id, member)).join(""));
  }
  function paintProfile(self: Self) {
    const email = get("[data-users-current-email]");
    if (email) email.textContent = self.email ?? t("users.notBound");
    const pending = get("[data-users-binding-state]");
    if (pending)
      pending.textContent = self.pending?.invitation ? t(("users." + self.pending.invitation.state) as MessageId) : "";
    for (const item of host.querySelectorAll<HTMLElement>("[data-users-smtp-required]"))
      item.hidden = Boolean(self.smtpConfigured);
  }
  const retryButton = () =>
    `<button type="button" class="wb-button" data-users-retry hidden>${copy("common.retry")}</button>`;
  function render(self: Self, mail: Mail | null, members: readonly Member[]) {
    const root = self.id === "installation",
      admin = self.role === "admin";
    const smtp = mail ?? { revision: 0, configured: false };
    setMessageHtml(
      host,
      `<div class="users-settings">
        <p role="status" data-users-notice></p>${retryButton()}
        <section class="users-section">
          <h2>${copy("users.profile")}</h2><p data-i18n-ignore>${e(self.username)}</p><p data-users-current-email></p>
          ${
            root
              ? `<p class="users-hint">${copy("users.bindHint")}</p>
            <form class="wb-form" data-users-bind><fieldset>
              ${field("users.email", "email", "email")}
              <button class="wb-button primary" type="submit" data-requires-smtp>${copy("users.bindEmail")}</button>
            </fieldset></form>
            <p role="status" data-users-binding-state></p>`
              : ""
          }
          <p class="users-hint" data-users-smtp-required>${copy("users.smtpRequired")}</p>
          <button type="button" class="wb-button" data-users-reset data-requires-smtp>${copy("users.requestReset")}</button>
        </section>
        <div class="sc-center"><section data-devices></section></div>
        ${admin ? adminMarkup(copy, field, smtp) : ""}
      </div>`,
    );
    mountDevices(host, t, signal);
    paintMembers(self, members);
    paintProfile(self);
  }

  function displayLoading() {
    setMessageHtml(host, `<p role="status" data-users-notice>${e(t("common.loading"))}</p>${retryButton()}`);
  }

  function onClick(event: MouseEvent) {
    if (!(event.target instanceof Element)) return;
    if (event.target.closest("[data-users-retry]")) actions.retry();
    else if (event.target.closest("[data-users-reset]")) actions.resetPassword();
    else {
      const button = event.target.closest<HTMLButtonElement>("[data-member-toggle],[data-member-resend]");
      if (button?.dataset.memberToggle) actions.updateMember(button.dataset.memberToggle, { toggle: true });
      if (button?.dataset.memberResend) actions.updateMember(button.dataset.memberResend, { resend: true });
    }
  }

  function onSubmit(event: SubmitEvent) {
    const form = event.target;
    if (!(form instanceof HTMLFormElement)) return;
    event.preventDefault();
    const fields = new FormData(form);
    if (form.hasAttribute("data-users-invite")) actions.invite(fields, () => form.reset());
    else if (form.hasAttribute("data-users-bind")) actions.bindEmail(fields);
    else if (form.hasAttribute("data-users-mail"))
      actions.saveMail(fields, () => {
        const password = form.querySelector<HTMLInputElement>('input[name="password"]');
        if (password) password.value = "";
      });
  }

  function onChange(event: Event) {
    const control = event.target;
    if (control instanceof HTMLSelectElement && control.dataset.memberRole)
      actions.updateMember(control.dataset.memberRole, { role: control.value });
  }

  function translate(self: Self, mail: Mail | null, members: readonly Member[]) {
    const forms = [...host.querySelectorAll<HTMLFormElement>("form")].map((form) => ({
      selector: form.hasAttribute("data-users-mail")
        ? "[data-users-mail]"
        : form.hasAttribute("data-users-bind")
          ? "[data-users-bind]"
          : "[data-users-invite]",
      values: [...new FormData(form)],
    }));
    render(self, mail, members);
    for (const { selector, values } of forms)
      for (const [key, value] of values) {
        const control = get<HTMLInputElement>(`${selector} [name="${key}"]`);
        if (control && typeof value === "string") control.value = value;
      }
  }

  function clearPasswords() {
    for (const input of host.querySelectorAll<HTMLInputElement>('input[type="password"]')) input.value = "";
  }

  host.addEventListener("click", onClick, { signal });
  host.addEventListener("submit", onSubmit, { signal });
  host.addEventListener("change", onChange, { signal });
  return { render, displayLoading, controls, notice, paintProfile, paintMembers, translate, clearPasswords };
}

function roleOptions(copy: (id: MessageId) => string, selected: Member["role"]) {
  return `<option value="member" ${selected === "member" ? "selected" : ""}>${copy("users.member")}</option>
    <option value="admin" ${selected === "admin" ? "selected" : ""}>${copy("users.admin")}</option>`;
}

function memberMarkup(copy: (id: MessageId) => string, selfId: string, member: Member) {
  const immutable = member.installation || member.id === selfId;
  const state: MessageId = !member.enabled
    ? "users.disabled"
    : member.activated || member.installation
      ? "users.active"
      : `users.${member.invitation?.state ?? "pending"}`;
  const disable = !immutable
    ? `<button type="button" class="wb-button" data-member-toggle="${e(member.id)}">${copy(member.enabled ? "users.disable" : "users.enable")}</button>`
    : "";
  const resend =
    !member.installation && !member.activated && member.enabled
      ? `<button type="button" class="wb-button" data-member-resend="${e(member.id)}">${copy("users.resend")}</button>`
      : "";
  return `<article class="users-member">
    <div class="users-member-copy">
      <strong data-i18n-ignore>${e(member.email ?? member.username ?? "")}</strong>
      <small>${copy(state)}${member.installation ? " · " + copy("users.installation") : ""}</small>
    </div>
    <div class="users-member-actions wb-form">
      <label class="wb-field"><span class="sr-only">${copy("users.role")}</span>
        <select data-member-role="${e(member.id)}" ${immutable ? "disabled" : ""}>${roleOptions(copy, member.role)}</select>
      </label>${disable}${resend}
    </div>
  </article>`;
}

function adminMarkup(
  copy: (id: MessageId) => string,
  field: (id: MessageId, name: string, type?: string, value?: string, required?: boolean) => string,
  smtp: Mail,
) {
  return `<section class="users-section">
    <h2>${copy("users.members")}</h2>
    <form class="wb-form" data-users-invite><fieldset class="users-invite-fields">
      ${field("users.email", "email", "email")}
      <label class="wb-field"><span>${copy("users.role")}</span><select name="role">${roleOptions(copy, "member")}</select></label>
      <button type="submit" class="wb-button primary" data-requires-smtp>${copy("users.invite")}</button>
    </fieldset></form><div data-users-list></div>
  </section>
  <section class="users-section"><details ${smtp.configured ? "" : "open"}>
    <summary><strong>${copy("users.smtpTitle")}</strong></summary>
    <form class="wb-form" data-users-mail><fieldset>
      <div class="users-mail-grid">
        ${field("users.host", "host", "text", smtp.host ?? "")}
        ${field("users.port", "port", "number", String(smtp.port ?? 587))}
        <label class="wb-field"><span>${copy("users.security")}</span>
          <select name="security">
            <option value="starttls" ${smtp.security === "starttls" ? "selected" : ""}>${copy("users.starttls")}</option>
            <option value="tls" ${smtp.security === "tls" ? "selected" : ""}>${copy("users.tls")}</option>
          </select>
        </label>
        ${field("users.from", "from", "email", smtp.from ?? "")}
        ${field("users.smtpUsername", "username", "text", smtp.username ?? "", false)}
        ${field("users.smtpPassword", "password", "password", "", false)}
        ${field("users.publicUrl", "publicUrl", "url", smtp.publicUrl ?? location.origin)}
      </div>
      <p class="users-hint">${copy("users.keepPassword")}</p>
      <details>
        <summary>${copy("users.advanced")}</summary>
        <label class="wb-field"><span>${copy("users.ca")}</span><textarea name="ca" rows="4">${e(smtp.ca ?? "")}</textarea></label>
      </details>
      <button type="submit" class="wb-button primary">${copy("users.saveTest")}</button>
    </fieldset></form>
  </details></section>`;
}
