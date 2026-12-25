import { escapeHtml as e } from "../../shared/html.js";
import { runtimeModels } from "../../shared/harness/runtime-selection.js";
import type { HarnessCatalog, HarnessProfileView, HarnessRuntimeView } from "../../shared/harness/contracts.js";
import type { MessageId, Translate } from "../../shared/i18n/messages.js";
import { codexIcon } from "../core/codex-icons.js";
import { busyIndicator } from "../ui/busy-indicator.js";
import { connectionSource, sourceLabel } from "./settings-presentation.js";
import type { RuntimeDraft } from "./settings-drafts.js";

export interface RuntimeEdit {
  runtime?: HarnessRuntimeView;
  preview?: HarnessRuntimeView;
  loading?: boolean;
  failed?: boolean;
  value: RuntimeDraft;
}

function field(t: Translate, caption: MessageId, control: string, hint?: MessageId) {
  return `<label class="wb-field"><span>${e(t(caption))}</span>${control}${hint ? `<small class="harness-field-hint">${e(t(hint))}</small>` : ""}</label>`;
}

function option(id: string, name: string, current: string) {
  return `<option value="${e(id)}"${id === current ? " selected" : ""}>${e(name)}</option>`;
}

function section(t: Translate, title: MessageId, icon: string, content: string) {
  return `<section class="harness-form-section"><header><span class="harness-section-icon" aria-hidden="true">${codexIcon(icon)}</span><h2>${e(t(title))}</h2></header><div class="harness-section-fields">${content}</div></section>`;
}

function connectorField(
  t: Translate,
  catalog: HarnessCatalog,
  profile: HarnessProfileView | undefined,
  edit: RuntimeEdit,
) {
  if (!profile?.modelConnectorProtocol) return "";
  const { runtime, value } = edit;
  const compatible = (catalog.modelConnections ?? []).filter(
    (connection) => connection.protocol === profile.modelConnectorProtocol,
  );
  const selected = compatible.some((connection) => connection.id === value.modelConnectorId);
  const current = value.modelConnectorId ?? "";
  return field(
    t,
    "harness.modelConnector",
    `<select name="modelConnectorId" required ${runtime ? "disabled" : ""}>${option("", t("harness.chooseModelConnector"), current)}${compatible.map((connection) => option(connection.id, connection.name + " · " + connection.model, current)).join("")}${current && !selected ? option(current, t("harness.modelConnectorUnavailable"), current) : ""}</select>`,
    runtime ? "harness.modelConnectorImmutable" : "harness.modelConnectorHint",
  );
}

function connectionFields(t: Translate, catalog: HarnessCatalog, edit: RuntimeEdit) {
  const { runtime, value } = edit;
  const groups = (["host", "process", "remote"] as const)
    .map((source) => {
      const profiles = catalog.profiles.filter((profile) => connectionSource(profile) === source);
      return profiles.length
        ? `<optgroup label="${e(t(sourceLabel(source)))}">${profiles.map((profile) => option(profile.id, profile.modelConnectorProtocol ? t("harness.modelApiProfile", { name: profile.name }) : profile.name, value.profileId)).join("")}</optgroup>`
        : "";
    })
    .join("");
  const profile = catalog.profiles.find((candidate) => candidate.id === value.profileId);
  return `<div class="harness-connection-fields">${field(t, "harness.name", `<input name="runtimeName" maxlength="80" required value="${e(value.name)}">`)}
  ${field(t, "harness.profile", `<select name="profileId" ${runtime ? "disabled" : ""}>${groups}</select>`, runtime ? "harness.accountHint" : "harness.sourceHint")}
  ${connectorField(t, catalog, profile, edit)}<p class="harness-field-hint">${e(t("harness.inheritedWorkspace"))}</p></div>`;
}

function modelFields(t: Translate, { runtime, preview, loading, failed, value }: RuntimeEdit) {
  runtime ??= preview;
  const models = runtime ? runtimeModels(runtime) : [];
  const hasModel = models.some((model) => model.id === value.model);
  const status = loading
    ? `<small role="status">${busyIndicator} ${e(t("harness.checking"))}</small>`
    : failed
      ? `<button type="button" class="wb-button" data-preview-retry>${e(t("harness.probe"))}</button>`
      : "";
  return `${status}${field(t, "harness.model", `<select name="model">${option("", t("harness.automatic"), value.model)}${models.map((model) => option(model.id, model.label, value.model)).join("")}${value.model && !hasModel ? option(value.model, value.model, value.model) : ""}</select>`)}<div class="wb-field harness-effort-field"><input type="hidden" name="effort"><div data-runtime-effort-slider></div></div>`;
}

function choice(
  t: Translate,
  name: keyof RuntimeDraft,
  label: MessageId,
  checked: boolean,
  hint?: MessageId,
  disabled = false,
) {
  const switchControl = name === "creationEnabled" || name === "creationImageUnderstanding";
  const input = `<input type="checkbox" ${switchControl ? 'role="switch"' : ""} name="${name}" ${disabled ? "disabled" : ""} ${checked && !disabled ? "checked" : ""}>`;
  return `<label class="wb-choice harness-choice"><span><strong>${e(t(label))}</strong>${hint ? `<small>${e(t(hint))}</small>` : ""}</span>${switchControl ? `<span class="pf-switch-control">${input}<span class="pf-switch-track" aria-hidden="true"></span></span>` : input}</label>`;
}

function capabilityFields(t: Translate, catalog: HarnessCatalog, { runtime, preview, value }: RuntimeEdit) {
  const discovered = runtime ?? preview;
  const model = discovered?.models.find((m) => (value.model ? m.id === value.model : m.isDefault));
  const image =
    model?.imageInput === false || discovered?.capabilities?.imageInput === false ? false : model?.imageInput;
  const hint =
    model?.creationTools === false
      ? "harness.modelNoTools"
      : image === false
        ? "harness.modelText"
        : image === true
          ? "harness.modelVision"
          : "harness.modelUnknown";
  const profile = catalog.profiles.find((entry) => entry.id === value.profileId);
  const supported = runtime?.creationSupported ?? profile?.creationSupported ?? false;
  const enabled = value.creationEnabled ?? runtime?.creationEnabled ?? profile?.creationDefaultEnabled ?? false;
  const badge = (label: MessageId, supported: boolean) =>
    `<span class="harness-capability-badge" data-supported="${supported}">${e(t(label))}</span>`;
  if (!supported)
    return `<div class="harness-capability-card"><div class="harness-capability-heading"><strong>${e(t("harness.creationEnabled"))}</strong>${badge("harness.creationUnavailable", false)}</div><p class="harness-field-hint">${e(t("harness.creationUnsupportedHint"))}</p></div>`;
  return `<div class="harness-capability-card">
    <div class="harness-capability-heading"><strong>${e(t("harness.creationCapabilityTitle"))}</strong>${badge("harness.creationSupported", true)}</div>
    <div class="harness-choice-list">
      ${choice(t, "creationEnabled", "harness.creationEnabled", enabled, "harness.creationEnabledHint")}
      ${choice(t, "creationImageUnderstanding", "harness.creationImageUnderstanding", value.creationImageUnderstanding !== false, "harness.creationImageUnderstandingHint", image === false)}
    </div>
    <p class="harness-field-hint" role="status">${e(t(hint))}</p>
    <div class="harness-capability-note">${codexIcon("info")}<span>${e(t("harness.creationMediaHint"))}</span></div>
  </div>`;
}

function availabilityFields(t: Translate, { runtime, value }: RuntimeEdit) {
  return `<div class="harness-choice-list">${choice(t, "enabled", "harness.enabled", value.enabled)}${choice(t, "botEnabled", "harness.botEnabled", value.botEnabled, runtime?.botSupported === false ? "harness.botUnsupported" : undefined)}${choice(t, "makeDefault", "harness.makeDefault", value.makeDefault, "harness.defaultHint")}</div>`;
}

export function runtimeForm(t: Translate, catalog: HarnessCatalog, edit: RuntimeEdit, busy: boolean, pending: boolean) {
  const profile = catalog.profiles.find((item) => item.id === edit.value.profileId);
  const { runtime } = edit;
  return `<form class="wb-form harness-form" aria-busy="${busy}">
    <div class="harness-form-panel">
      ${section(t, "harness.sectionConnection", "plug", connectionFields(t, catalog, edit))}
      ${section(t, "harness.sectionModel", "slidersHorizontal", modelFields(t, edit))}
      ${section(t, "harness.sectionCapabilities", "sparkles", capabilityFields(t, catalog, edit))}
      ${section(t, "harness.sectionAvailability", "shield", availabilityFields(t, edit))}
    </div>
    <div class="harness-form-footer">
      <div class="harness-form-footer-secondary">${runtime && !runtime.isDefault ? `<button class="wb-button danger harness-delete-button" type="button" data-harness-remove>${codexIcon("trash")}${e(t("harness.remove"))}</button>` : runtime?.isDefault ? `<p class="harness-field-hint">${e(t("harness.removeDefaultHint"))}</p>` : ""}</div>
      <div class="harness-actions"><button type="button" class="wb-button" data-harness-cancel>${e(t(pending ? "harness.back" : "common.cancel"))}</button>${runtime ? `<button type="button" class="wb-button" data-harness-probe>${busy ? busyIndicator : codexIcon("plug")}${e(t(busy ? "harness.checking" : "harness.probe"))}</button>` : ""}<button class="wb-button primary" type="submit">${e(t(busy && !runtime && profile?.kind === "antigravity" && profile.connectionSource !== "host" ? "harness.preparingAgy" : pending ? "harness.retryCreation" : "harness.save"))}</button></div>
    </div>
  </form>`;
}
