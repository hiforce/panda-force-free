import type { MessageId, Translate } from "../../shared/i18n/messages.js";
import type { RemoteConnection, RemoteCredential, RemoteHostKey } from "../../shared/workspace-tools/remote.js";
import { escapeHtml } from "../../shared/html.js";
import { requireElement } from "../core/dom.js";
import { localizeText, messageHtml, setMessageHtml } from "../i18n/index.js";
import { busyIndicator } from "../ui/busy-indicator.js";
import { ModalDialog } from "../ui/modal-dialog.js";

export type RemoteEditorAction = "submit" | "recheck" | "remove";
export type RemoteEditorOperation = "probe" | "commit";

function formMarkup(t: Translate, profile?: RemoteConnection) {
  const msg = (key: MessageId) => messageHtml(key, undefined, t);
  const field = (name: string, label: MessageId, input: string) =>
    `<label class="wb-field" for="remote-field-${name}"><span>${msg(label)}</span>${input}</label>`;
  const input = (name: string, value: string, options: string) =>
    `<input id="remote-field-${name}" name="ssh-${name}" value="${escapeHtml(value)}" ${options}>`;
  const method = profile?.method || "password";
  return `<header><h2 id="remote-editor-title">${msg(profile ? "remoteTools.edit" : "remoteTools.add")}</h2></header>
    <form class="wb-form">
      <div class="remote-editor-body">
      <div data-remote-fields>
      ${field("name", "remoteTools.name", input("name", profile?.name || "", 'required maxlength="120" autocomplete="off" autofocus'))}
      <div class="remote-endpoint-fields">
        ${field("host", "remoteTools.host", input("host", profile?.host || "", 'required maxlength="253" spellcheck="false" autocapitalize="none" autocomplete="off"'))}
        ${field("port", "remoteTools.port", input("port", String(profile?.port ?? 22), 'type="number" required min="1" max="65535"'))}
      </div>
      ${field("username", "remoteTools.username", input("username", profile?.username || "", 'required maxlength="64" autocomplete="off" autocapitalize="none"'))}
      ${field(
        "method",
        "connections.authMethod",
        `<select id="remote-field-method" name="ssh-method">
        <option value="password" ${method === "password" ? "selected" : ""}>${msg("connections.password")}</option>
        <option value="privateKey" ${method === "privateKey" ? "selected" : ""}>${msg("remoteTools.sshKey")}</option>
      </select>`,
      )}
      <div data-remote-credential="password">${field("password", "connections.password", input("password", "", 'type="password" maxlength="4096" autocomplete="new-password"'))}</div>
      <div data-remote-credential="privateKey">
        ${field("privateKey", "connections.privateKey", '<textarea id="remote-field-privateKey" name="ssh-privateKey" maxlength="32768" rows="4" spellcheck="false" autocapitalize="none" autocomplete="off"></textarea>')}
        ${field("passphrase", "connections.passphrase", input("passphrase", "", 'type="password" maxlength="4096" autocomplete="new-password"'))}
      </div>
      ${
        profile
          ? `<p class="wb-help">${msg("remoteTools.keepCredential")}</p>
      <details class="remote-saved-host" data-remote-saved-host>
        <summary>${msg("remoteTools.savedHostKey")}</summary>
        <code>${escapeHtml(profile.hostKey)}</code>
        <button type="button" class="wb-button" data-remote-recheck>${msg("remoteTools.recheckHost")}</button>
      </details>`
          : ""
      }
      </div>
      <section hidden data-remote-review class="remote-key-review" aria-labelledby="remote-review-title">
        <h3 id="remote-review-title" tabindex="-1">${msg("remoteTools.reviewHostKey")}</h3>
        <p class="remote-key-address" data-remote-address></p>
        <dl>
          <div data-remote-previous hidden>
            <dt>${msg("remoteTools.savedHostKey")}</dt><dd><code>${escapeHtml(profile?.hostKey ?? "")}</code></dd>
          </div>
          <div>
            <dt>${msg("remoteTools.hostKey")}</dt><dd><code data-remote-key></code></dd>
          </div>
        </dl>
        <p class="wb-help" data-remote-review-help></p>
      </section>
      <p data-remote-editor-error role="alert" hidden></p>
      </div>
      <footer class="remote-editor-actions">
        ${profile ? `<button type="button" class="wb-button danger" data-remote-remove>${msg("remoteTools.remove")}</button>` : ""}
        <div class="confirmation-actions remote-editor-submit-actions">
        <button type="button" class="wb-button" data-remote-back hidden>${msg("remoteTools.editHostDetails")}</button>
        <button type="button" class="wb-button" data-remote-cancel>${msg("common.cancel")}</button>
        <button type="submit" class="wb-button primary">${msg("common.save")}</button>
        </div>
      </footer>
    </form>`;
}

interface EditorControls {
  submit(): void;
  cancel(): void;
  closed(): void;
  back(): void;
  recheck(): void;
  remove(): void;
  changed(endpoint: boolean): void;
}

export class RemoteEditorView {
  private readonly modal = new ModalDialog("workbench-dialog remote-editor");
  private readonly form: HTMLFormElement;
  private readonly fields: HTMLElement;
  private readonly review: HTMLElement;
  private readonly error: HTMLElement;
  private readonly cancel: HTMLButtonElement;
  private readonly back: HTMLButtonElement;
  private readonly actions: {
    submit: HTMLButtonElement;
    recheck: HTMLButtonElement | null;
    remove: HTMLButtonElement | null;
  };
  private readonly methodField: HTMLSelectElement;
  private readonly password: HTMLInputElement;
  private readonly key: HTMLTextAreaElement;
  private readonly phrase: HTMLInputElement;
  private readonly nameField: HTMLInputElement;
  private readonly host: HTMLInputElement;
  private readonly port: HTMLInputElement;
  private readonly usernameField: HTMLInputElement;

  constructor(
    private readonly t: Translate,
    profile: RemoteConnection | undefined,
  ) {
    const { element } = this.modal;
    element.setAttribute("aria-labelledby", "remote-editor-title");
    setMessageHtml(element, formMarkup(t, profile));
    this.form = requireElement("form", element);
    this.fields = requireElement("div[data-remote-fields]", this.form);
    this.review = requireElement("section[data-remote-review]", this.form);
    this.error = requireElement("p[data-remote-editor-error]", this.form);
    this.cancel = requireElement("button[data-remote-cancel]", this.form);
    this.back = requireElement("button[data-remote-back]", this.form);
    this.actions = {
      submit: requireElement('button[type="submit"]', this.form),
      recheck: this.form.querySelector("[data-remote-recheck]"),
      remove: this.form.querySelector("[data-remote-remove]"),
    };
    this.methodField = requireElement("select#remote-field-method", this.fields);
    this.password = requireElement("input#remote-field-password", this.fields);
    this.key = requireElement("textarea#remote-field-privateKey", this.fields);
    this.phrase = requireElement("input#remote-field-passphrase", this.fields);
    this.nameField = requireElement("input#remote-field-name", this.fields);
    this.host = requireElement("input#remote-field-host", this.fields);
    this.port = requireElement("input#remote-field-port", this.fields);
    this.usernameField = requireElement("input#remote-field-username", this.fields);
  }

  get isOpen() {
    return this.modal.element.open;
  }

  get target() {
    return { host: this.host.value.trim().toLowerCase(), port: this.port.valueAsNumber };
  }

  get name() {
    return this.nameField.value;
  }

  get username() {
    return this.usernameField.value;
  }

  get method() {
    return this.methodField.value === "password" ? "password" : "privateKey";
  }

  get credential(): RemoteCredential | undefined {
    if (this.method === "password") {
      return this.password.value ? { method: "password", password: this.password.value } : undefined;
    }
    return this.key.value
      ? { method: "privateKey", privateKey: this.key.value, passphrase: this.phrase.value }
      : undefined;
  }

  show(controls: EditorControls) {
    for (const field of [this.host, this.port]) field.addEventListener("input", () => controls.changed(true));
    this.usernameField.addEventListener("input", () => controls.changed(false));
    this.methodField.onchange = () => controls.changed(false);
    this.cancel.onclick = controls.cancel;
    this.back.onclick = controls.back;
    if (this.actions.recheck) this.actions.recheck.onclick = controls.recheck;
    if (this.actions.remove) this.actions.remove.onclick = controls.remove;
    this.form.onsubmit = (event) => {
      event.preventDefault();
      controls.submit();
    };
    this.modal.interceptCancel(controls.cancel);
    this.modal.element.addEventListener("close", controls.closed, { once: true });
    this.modal.show();
  }

  render(view: { reviewing: boolean; savedHost: boolean; needsCredential: boolean; hostKnown: boolean }) {
    const { reviewing, needsCredential, savedHost, hostKnown } = view;
    this.fields.hidden = reviewing;
    this.review.hidden = !reviewing;
    const submit = this.actions.submit;
    submit.formNoValidate = reviewing;
    this.cancel.hidden = reviewing;
    this.back.hidden = !reviewing;
    if (this.actions.remove) this.actions.remove.hidden = reviewing;
    this.fields.querySelector("[data-remote-saved-host]")?.toggleAttribute("hidden", !savedHost);
    const usePassword = this.method === "password";
    requireElement('[data-remote-credential="password"]', this.fields).toggleAttribute("hidden", !usePassword);
    requireElement('[data-remote-credential="privateKey"]', this.fields).toggleAttribute("hidden", usePassword);
    this.password.required = !reviewing && usePassword && needsCredential;
    this.key.required = !reviewing && !usePassword && needsCredential;
    this.password.disabled = reviewing || !usePassword;
    this.key.disabled = this.phrase.disabled = reviewing || usePassword;
    localizeText(
      submit,
      reviewing ? "remoteTools.confirmHostKey" : hostKnown ? "common.save" : "remoteTools.readHostKey",
      undefined,
      this.t,
    );
  }

  presentHostKey(key: RemoteHostKey, changed: boolean) {
    requireElement("[data-remote-previous]", this.review).toggleAttribute("hidden", !changed);
    requireElement("[data-remote-key]", this.review).textContent = key.hostKey;
    requireElement("[data-remote-address]", this.review).textContent =
      (key.host.includes(":") ? `[${key.host}]` : key.host) + ":" + key.port;
    localizeText(
      requireElement("[data-remote-review-help]", this.review),
      changed ? "remoteTools.changedHostKeyHelp" : "remoteTools.reviewHostKeyHelp",
      undefined,
      this.t,
    );
    this.review.hidden = false;
    requireElement("h3#remote-review-title", this.review).focus();
  }

  showError(message?: MessageId) {
    this.error.hidden = !message;
    if (message) localizeText(this.error, message, undefined, this.t);
  }

  busy(action: RemoteEditorAction, operation?: RemoteEditorOperation) {
    const button = this.actions[action];
    if (!button) return;
    if (operation) {
      const label = operation === "commit" ? "remoteTools.saving" : "remoteTools.readingHostKey";
      this.showError();
      button.style.minInlineSize = button.getBoundingClientRect().width + "px";
      setMessageHtml(button, busyIndicator);
      button.setAttribute("aria-label", this.t(label));
      button.setAttribute("aria-busy", "true");
    } else {
      button.style.removeProperty("min-inline-size");
      button.removeAttribute("aria-label");
      button.removeAttribute("aria-busy");
      if (action === "recheck") localizeText(button, "remoteTools.recheckHost", undefined, this.t);
      if (action === "remove") localizeText(button, "remoteTools.remove", undefined, this.t);
    }
    for (const control of [this.actions.submit, this.cancel, this.back, this.actions.recheck, this.actions.remove]) {
      if (control) control.disabled = Boolean(operation);
    }
    const locking = operation === "commit";
    for (const field of [
      this.nameField,
      this.host,
      this.port,
      this.usernameField,
      this.password,
      this.key,
      this.phrase,
    ]) {
      field.readOnly = locking;
    }
    this.methodField.disabled = locking;
  }

  focusHost() {
    this.host.focus();
  }

  focusCredential() {
    (this.method === "password" ? this.password : this.key).focus();
  }

  dispose() {
    this.password.value = this.key.value = this.phrase.value = "";
    this.modal.close();
    this.modal.element.remove();
    if (!document.querySelector("dialog[open]")) this.modal.restoreFocus();
  }
}
