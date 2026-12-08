import {
  connectorLocales,
  type ConnectorField,
  type ConnectorLocalizedText,
  type ConnectorSettings,
  type ConnectorTypeView,
  type ConnectorView,
} from "../../shared/connectors/contracts.js";
import type { MessageId, Translate } from "../../shared/i18n/messages.js";
import { escapeHtml } from "../../shared/html.js";
import { requireElement } from "../core/dom.js";
import { localizeText, messageHtml, setMessageHtml } from "../i18n/index.js";
import { ModalDialog } from "../ui/modal-dialog.js";
import { confirmAction } from "../ui/confirmation-dialog.js";
import { connectorApi, SystemConnectorApiError } from "./connector-api.js";

export function connectorLabel(value: ConnectorLocalizedText) {
  const locale = connectorLocales.find((locale) => locale === document.documentElement.lang);
  return value[locale ?? "en"] || value.en;
}
function fieldMarkup(field: ConnectorField, value: string) {
  const label = escapeHtml(connectorLabel(field.label)),
    name = escapeHtml(field.id);
  const common =
    'name="' +
    name +
    '" data-connector-input="' +
    name +
    '" autocomplete="' +
    (field.group === "credentials" ? "new-password" : "off") +
    '"';
  let control: string;
  if (field.kind === "select")
    control =
      "<select " +
      common +
      ">" +
      (field.options ?? [])
        .map(
          (option) =>
            '<option value="' +
            escapeHtml(option.value) +
            '"' +
            (option.value === value ? " selected" : "") +
            " data-i18n-ignore>" +
            escapeHtml(connectorLabel(option.label)) +
            "</option>",
        )
        .join("") +
      "</select>";
  else if (field.kind === "multiline")
    control =
      "<textarea " +
      common +
      ' rows="4" maxlength="' +
      (field.group === "credentials" ? 32768 : 8192) +
      '" spellcheck="false">' +
      escapeHtml(value) +
      "</textarea>";
  else
    control =
      "<input " +
      common +
      ' type="' +
      (field.kind === "password" ? "password" : field.kind === "url" ? "url" : "text") +
      '" maxlength="' +
      (field.group === "credentials" ? 16384 : 8192) +
      '" spellcheck="false" value="' +
      escapeHtml(value) +
      '">';
  return (
    '<label class="wb-field" data-connector-field="' +
    name +
    '"><span data-i18n-ignore>' +
    label +
    "</span>" +
    control +
    (field.hint
      ? '<small class="wb-help" data-i18n-ignore>' + escapeHtml(connectorLabel(field.hint)) + "</small>"
      : "") +
    "</label>"
  );
}
export function openConnectorEditor(
  t: Translate,
  types: ConnectorTypeView[],
  onSaved: () => void,
  existing?: ConnectorView,
) {
  const modal = new ModalDialog("workbench-dialog remote-editor connector-editor");
  const dialog = modal.element,
    lifetime = new AbortController();
  const msg = (id: MessageId) => messageHtml(id, undefined, t);
  const source = existing ? types.find((item) => item.id === existing.typeId) : types[0];
  if (!source) {
    dialog.remove();
    return () => {};
  }
  dialog.setAttribute("aria-labelledby", "connector-editor-title");
  const id = existing?.id ?? crypto.randomUUID();
  setMessageHtml(
    dialog,
    '<header><h2 id="connector-editor-title">' +
      msg(existing ? "connectors.edit" : "connectors.add") +
      "</h2></header>" +
      '<form class="wb-form"><div class="remote-editor-body">' +
      '<label class="wb-field"><span>' +
      msg("connectors.type") +
      '</span><select name="connectorType" ' +
      (existing ? "disabled" : "") +
      ">" +
      types
        .map(
          (type) =>
            '<option value="' +
            escapeHtml(type.id) +
            '" ' +
            (type.id === source.id ? "selected" : "") +
            " data-i18n-ignore>" +
            escapeHtml(connectorLabel(type.title)) +
            "</option>",
        )
        .join("") +
      '</select></label><p class="wb-help" data-connector-description data-i18n-ignore></p>' +
      '<label class="wb-field"><span>' +
      msg("connectors.name") +
      '</span><input name="connectorName" required maxlength="120" autocomplete="off" value="' +
      escapeHtml(existing?.name ?? "") +
      '"></label>' +
      "<fieldset data-connector-settings><legend>" +
      msg("connectors.configuration") +
      "</legend><div data-connector-settings-fields></div></fieldset>" +
      '<div data-connector-host-key-action hidden><button type="button" class="wb-button" data-connector-observe-host>' +
      msg("connectors.observeHostKey") +
      '</button><p class="wb-help" role="status" data-connector-host-observation hidden></p></div>' +
      (existing
        ? '<p class="wb-help">' +
          msg("connectors.credentialStored") +
          '</p><label class="wb-choice"><input type="checkbox" data-connector-replace><span>' +
          msg("connectors.replaceCredential") +
          "</span></label>"
        : "") +
      "<fieldset data-connector-credentials><legend>" +
      msg("connectors.credentials") +
      "</legend><div data-connector-credential-fields></div></fieldset>" +
      '<label class="wb-choice"><input type="checkbox" name="connectorEnabled" ' +
      (!existing || existing.enabled ? "checked" : "") +
      "><span>" +
      msg("connectors.enabled") +
      "</span></label>" +
      '<p role="status" data-connector-editor-error hidden></p></div><div class="remote-editor-actions">' +
      '<button class="wb-button" type="button" data-connector-cancel>' +
      msg("connectors.cancel") +
      "</button>" +
      '<button class="wb-button primary" type="submit">' +
      msg("connectors.save") +
      "</button></div></form>",
  );
  const form = requireElement("form", dialog) as HTMLFormElement;
  const typeSelect = requireElement('[name="connectorType"]', form) as HTMLSelectElement;
  const name = requireElement('[name="connectorName"]', form) as HTMLInputElement;
  const enabled = requireElement('[name="connectorEnabled"]', form) as HTMLInputElement;
  const replace = form.querySelector<HTMLInputElement>("[data-connector-replace]");
  const settingsFields = requireElement("[data-connector-settings-fields]", form);
  const credentialFields = requireElement("[data-connector-credential-fields]", form);
  const credentialSet = requireElement("[data-connector-credentials]", form) as HTMLFieldSetElement;
  const feedback = requireElement("[data-connector-editor-error]", form);
  const submit = requireElement('button[type="submit"]', form) as HTMLButtonElement;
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
  let closed = false,
    busy = false,
    type = source;
  function close() {
    if (closed) return;
    closed = true;
    lifetime.abort();
    // Replacement material is never retained in browser storage or a detached form.
    for (const control of credentialFields.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>("input,textarea"))
      control.value = "";
    modal.close();
    dialog.remove();
    modal.restoreFocus();
  }
  const control = (field: string) =>
    form.querySelector<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>(
      '[data-connector-input="' + CSS.escape(field) + '"]',
    );
  function sync() {
    const replacing = !existing || replace?.checked === true;
    credentialSet.hidden = !replacing;
    credentialSet.disabled = !replacing;
    hostAction.hidden = !type.actions?.includes("observe-ssh-host-key") || control("method")?.value !== "ssh";
    hostButton.disabled = busy || observing;
    if (!hostAction.hidden) {
      const publicKey = control("hostKey"),
        fingerprint = control("fingerprint");
      if (publicKey) publicKey.value = approvedHost?.hostKey ?? "";
      if (fingerprint) fingerprint.value = approvedHost?.fingerprint ?? "";
    }
    submit.disabled = busy || observing;
    for (const field of type.fields) {
      const input = control(field.id);
      if (!input) continue;
      const active =
        (!field.when || control(field.when.field)?.value === field.when.equals) &&
        (field.group !== "credentials" || replacing);
      const wrapper = input.closest<HTMLElement>("[data-connector-field]");
      const managedHostKey = !hostAction.hidden && (field.id === "hostKey" || field.id === "fingerprint");
      if (wrapper) wrapper.hidden = !active || (managedHostKey && field.id === "hostKey");
      input.disabled = !active || busy;
      input.required = active && field.required && !managedHostKey;
      if (managedHostKey && (input instanceof HTMLInputElement || input instanceof HTMLTextAreaElement))
        input.readOnly = true;
    }
  }
  function renderFields() {
    hostObservation.hidden = true;
    requireElement("[data-connector-description]", form).textContent = connectorLabel(type.description);
    setMessageHtml(
      settingsFields,
      type.fields
        .filter((f) => f.group === "settings")
        .map((f) => fieldMarkup(f, existing?.settings[f.id] ?? ""))
        .join(""),
    );
    setMessageHtml(
      credentialFields,
      type.fields
        .filter((f) => f.group === "credentials")
        .map((f) => fieldMarkup(f, ""))
        .join(""),
    );
    sync();
  }
  typeSelect.onchange = () => {
    const selected = types.find((item) => item.id === typeSelect.value);
    if (selected && !existing) {
      type = selected;
      approvedHost = undefined;
      renderFields();
    }
  };
  form.addEventListener("change", sync);
  function relevantRepository(repository: string, sourceType: string) {
    return !closed && type.id === sourceType && control("repository")?.value === repository && !hostAction.hidden;
  }
  async function approveHost(): Promise<boolean> {
    if (closed || busy || observing || hostAction.hidden) return false;
    const repository = control("repository")?.value;
    if (!repository) {
      localizeText(hostObservation, "connectors.errorInvalidInput", undefined, t);
      hostObservation.hidden = false;
      return false;
    }
    const sourceType = type.id;
    observing = true;
    sync();
    localizeText(hostObservation, "connectors.hostKeyLoading", undefined, t);
    hostObservation.hidden = false;
    try {
      const observed = await connectorApi.observeHost(repository, lifetime.signal);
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
          signal: lifetime.signal,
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
      if (!closed)
        localizeText(
          hostObservation,
          error instanceof SystemConnectorApiError ? error.messageId : "connectors.errorUnavailable",
          undefined,
          t,
        );
      return false;
    } finally {
      observing = false;
      if (!closed) sync();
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
      sync();
    }
  });
  modal.interceptCancel(close);
  requireElement("[data-connector-cancel]", form).addEventListener("click", close);
  form.onsubmit = async (event) => {
    event.preventDefault();
    if (busy || observing || closed) return;
    if (!hostAction.hidden && (!approvedHost || approvedHost.repository !== control("repository")?.value)) {
      if (!(await approveHost()) || closed) return;
    }
    if (!form.reportValidity()) return;
    const settings: ConnectorSettings = {},
      credentials: ConnectorSettings = {};
    for (const field of type.fields) {
      const input = control(field.id);
      if (input && !input.disabled) {
        if (field.group === "settings") settings[field.id] = input.value;
        else if (input.value) credentials[field.id] = input.value;
      }
    }
    busy = true;
    submit.disabled = true;
    feedback.hidden = true;
    sync();
    try {
      await connectorApi.save(
        {
          id,
          typeId: type.id,
          revision: existing?.revision ?? 0,
          name: name.value,
          enabled: enabled.checked,
          settings,
          ...(!existing || replace?.checked ? { credentials } : {}),
        },
        lifetime.signal,
      );
      if (!closed) {
        close();
        onSaved();
      }
    } catch (error) {
      if (closed) return;
      localizeText(
        feedback,
        error instanceof SystemConnectorApiError ? error.messageId : "connectors.errorUnavailable",
        undefined,
        t,
      );
      feedback.hidden = false;
    } finally {
      busy = false;
      if (!closed) {
        submit.disabled = false;
        sync();
      }
    }
  };
  renderFields();
  modal.show({ initialFocus: existing ? name : typeSelect });
  return close;
}
