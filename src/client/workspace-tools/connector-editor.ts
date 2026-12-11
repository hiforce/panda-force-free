import type { ConnectorSettings, ConnectorTypeView, ConnectorView } from "../../shared/connectors/contracts.js";
import type { Translate } from "../../shared/i18n/messages.js";
import { requireElement } from "../core/dom.js";
import { localizeText, setMessageHtml } from "../i18n/index.js";
import { ModalDialog } from "../ui/modal-dialog.js";
import { connectorApi, SystemConnectorApiError } from "./connector-api.js";
import { connectorLabel, fieldMarkup, renderConnectorEditorForm } from "./connector-editor-form.js";
import { createConnectorHostTrust } from "./connector-host-trust.js";

export { connectorLabel };
export function openConnectorEditor(
  t: Translate,
  types: ConnectorTypeView[],
  onSaved: () => void,
  existing?: ConnectorView,
) {
  const modal = new ModalDialog("workbench-dialog remote-editor connector-editor");
  const dialog = modal.element,
    lifetime = new AbortController();
  const source = existing ? types.find((item) => item.id === existing.typeId) : types[0];
  if (!source) {
    dialog.remove();
    return () => {};
  }
  const id = existing?.id ?? crypto.randomUUID();
  renderConnectorEditorForm(dialog, t, types, source, existing);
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
  const host = createConnectorHostTrust({
    form,
    control,
    type: () => type,
    busy: () => busy,
    closed: () => closed,
    changed: sync,
    signal: lifetime.signal,
    t,
    existing,
    replace,
  });
  function sync() {
    const replacing = !existing || replace?.checked === true;
    credentialSet.hidden = !replacing;
    credentialSet.disabled = !replacing;
    host.sync();
    submit.disabled = busy || host.observing();
    for (const field of type.fields) {
      const input = control(field.id);
      if (!input) continue;
      const active =
        (!field.when || control(field.when.field)?.value === field.when.equals) &&
        (field.group !== "credentials" || replacing);
      const wrapper = input.closest<HTMLElement>("[data-connector-field]");
      const managedHostKey = host.active() && (field.id === "hostKey" || field.id === "fingerprint");
      if (wrapper) wrapper.hidden = !active || (managedHostKey && field.id === "hostKey");
      input.disabled = !active || busy;
      input.required = active && field.required && !managedHostKey;
      if (managedHostKey && (input instanceof HTMLInputElement || input instanceof HTMLTextAreaElement))
        input.readOnly = true;
    }
  }
  function renderFields() {
    host.hideStatus();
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
      host.reset();
      renderFields();
    }
  };
  form.addEventListener("change", sync);
  modal.interceptCancel(close);
  requireElement("[data-connector-cancel]", form).addEventListener("click", close);
  form.onsubmit = async (event) => {
    event.preventDefault();
    if (busy || host.observing() || closed) return;
    if (host.requiresApproval()) {
      if (!(await host.approve()) || closed) return;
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
