import { escapeHtml } from "../../shared/html.js";
import type { MessageId, Translate } from "../../shared/i18n/messages.js";
import type { SessionControlView } from "../contracts/session-workspace.js";
import { codexIcon } from "../core/codex-icons.js";
import { messageHtml } from "../i18n/index.js";
import { mountReasoningSlider } from "../runtime-models/reasoning-slider.js";

export function mountSessionEfforts(
  host: HTMLElement,
  selected: SessionControlView["models"][number] | undefined,
  effort: string,
  t: Translate,
  change: (effort: string) => void,
) {
  const choices = selected?.efforts ?? [];
  const defaultEffort = selected?.defaultEffort;
  const option =
    choices.find((item) => item.id === effort) ??
    (defaultEffort ? choices.find((item) => item.id === defaultEffort) : undefined) ??
    choices[0];
  const next = option?.id ?? "";
  mountReasoningSlider(host, choices, next, t("common.reasoningEffort"), change);
  return next;
}

export function refreshSettingsFields(dialog: HTMLDialogElement, render: () => void) {
  const focused = dialog.contains(document.activeElement) ? document.activeElement : null;
  const selector = focused?.id
    ? `#${CSS.escape(focused.id)}`
    : focused instanceof HTMLInputElement
      ? `input[name="${CSS.escape(focused.name)}"][value="${CSS.escape(focused.value)}"]`
      : "";
  render();
  const next = selector ? dialog.querySelector(selector) : null;
  if (next instanceof HTMLElement) next.focus({ preventScroll: true });
}

/** Shared model controls render into dialogs or an inspector without owning session state. */
export function sessionModelFields(
  models: SessionControlView["models"],
  selection: { model: string; effort: string; modelId?: string; effortsId?: string },
  t: Translate,
) {
  const modelId = selection.modelId || "sessionSettingModel",
    effortsId = selection.effortsId || "sessionSettingEfforts";
  return `<label class="session-form-label" for="${escapeHtml(modelId)}">${messageHtml("common.model", undefined, t)}</label>
    <select class="session-field" id="${escapeHtml(modelId)}" ${models.length ? "" : "disabled"}>
      ${models.map((item) => `<option value="${escapeHtml(item.id)}" ${item.id === selection.model ? "selected" : ""}>${escapeHtml(item.label)}</option>`).join("")}
    </select>
    <fieldset class="session-effort-fieldset"><legend class="sr-only">${messageHtml("common.reasoningEffort", undefined, t)}</legend>
      <div id="${escapeHtml(effortsId)}"></div>
    </fieldset>`;
}

export function sessionSettingsMarkup(
  snapshot: SessionControlView,
  {
    kind,
    model,
    effort,
    permission,
    navigation,
    runtime,
    canSave,
  }: {
    kind: "model" | "permissions";
    model: string;
    effort: string;
    permission: string;
    navigation: boolean;
    runtime: string | null;
    canSave: boolean;
  },
  t: Translate,
) {
  const label = (key: MessageId) => messageHtml(key, undefined, t);
  const fields =
    kind === "model"
      ? runtime !== null
        ? runtime +
          (snapshot.permissionOwner === "creation"
            ? `<p class="session-caption">${label("harness.mediaHint")}</p>`
            : "")
        : `${navigation ? `<div class="composer-settings-models" role="group" aria-label="${escapeHtml(t("common.selectModel"))}">${snapshot.models.map((item) => `<button type="button" class="composer-settings-row" data-settings-model="${escapeHtml(item.id)}" aria-pressed="${item.id === model}">${codexIcon("sparkles")}<span><strong>${escapeHtml(item.label)}</strong></span>${item.id === model ? codexIcon("check") : ""}</button>`).join("")}</div><div class="session-effort-fieldset" id="sessionSettingEfforts"></div>` : sessionModelFields(snapshot.models, { model, effort }, t)}
        ${snapshot.models.length ? "" : `<button type="button" class="session-button" id="sessionReloadModels">${label("sessions.retryLoadingModels")}</button>`}
        `
      : `<fieldset class="session-permission-fieldset">
          <legend class="sr-only">${label("common.permissions")}</legend>
          ${snapshot.permissions.map((item) => `<label class="session-permission-choice ${item.allowed ? "" : "unavailable"}"><input type="radio" name="session-permission" value="${escapeHtml(item.id)}" ${item.id === permission ? "checked" : ""} ${item.allowed ? "" : "disabled"} /><span><strong>${escapeHtml(item.label)}</strong><small>${escapeHtml(item.description)}</small>${item.unavailableReason ? `<small data-permission-unavailable>${escapeHtml(item.unavailableReason)}</small>` : ""}</span></label>`).join("")}
        </fieldset>`;
  return `<header class="session-dialog-heading composer-panel-heading">
      ${navigation ? `<button type="button" class="composer-panel-action" data-settings-back aria-label="${escapeHtml(t("common.back"))}">${codexIcon("chevronLeft")}</button>` : ""}
      <div><p class="session-eyebrow">PandaForce</p><h2 id="sessionSettingsDialogTitle" tabindex="-1">${label(kind === "model" ? "sessionview.modelReasoning" : "common.permissions")}</h2></div>
      <button type="button" class="composer-panel-action" data-settings-dismiss aria-label="${escapeHtml(t("common.close"))}">${codexIcon("x")}</button>
    </header>
    <form id="sessionSettingsForm" class="session-dialog-form">
      <div class="session-dialog-body"><p class="session-caption">${label(snapshot.settingsHint || "sessionview.nextInstruction")}</p>${fields}${runtime !== null ? '<p class="session-caption" data-settings-submit-error role="alert" hidden></p>' : ""}</div>
      <footer class="session-dialog-actions">
        <button type="button" class="session-button" data-settings-dismiss>${label("common.cancel")}</button>
        <button type="submit" class="session-button primary" ${canSave || runtime !== null ? "" : "disabled"}>${label("sessionview.saveSettings")}</button>
      </footer>
    </form>`;
}
