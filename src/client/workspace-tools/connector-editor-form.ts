import {
  connectorLocales,
  type ConnectorField,
  type ConnectorLocalizedText,
  type ConnectorTypeView,
  type ConnectorView,
} from "../../shared/connectors/contracts.js";
import type { MessageId, Translate } from "../../shared/i18n/messages.js";
import { escapeHtml } from "../../shared/html.js";
import { messageHtml, setMessageHtml } from "../i18n/index.js";

export function connectorLabel(value: ConnectorLocalizedText) {
  const locale = connectorLocales.find((locale) => locale === document.documentElement.lang);
  return value[locale ?? "en"] || value.en;
}
export function fieldMarkup(field: ConnectorField, value: string) {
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

/** The form view owns descriptor markup; the editor owns its lifetime and submission. */
export function renderConnectorEditorForm(
  dialog: HTMLDialogElement,
  t: Translate,
  types: ConnectorTypeView[],
  source: ConnectorTypeView,
  existing?: ConnectorView,
) {
  const msg = (id: MessageId) => messageHtml(id, undefined, t);
  dialog.setAttribute("aria-labelledby", "connector-editor-title");
  setMessageHtml(
    dialog,
    '<header><h2 id="connector-editor-title">' +
      msg(
        types.length === 1
          ? existing
            ? "creation.credentialEdit"
            : "creation.credentialAdd"
          : existing
            ? "connectors.edit"
            : "connectors.add",
      ) +
      "</h2></header>" +
      '<form class="wb-form"><div class="remote-editor-body">' +
      '<label class="wb-field"' +
      (types.length === 1 ? " hidden" : "") +
      "><span>" +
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
      '</legend><div data-key-source hidden><label class="wb-choice"><input type="checkbox" data-use-container-key><span>' +
      msg("connectors.useContainerKey") +
      "</span></label><div data-container-key></div></div><div data-connector-credential-fields></div></fieldset>" +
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
}
