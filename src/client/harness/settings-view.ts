import { escapeHtml } from "../../shared/html.js";
import { runtimeModels } from "../../shared/harness/runtime-selection.js";
import type { HarnessCatalog, HarnessPingResult, HarnessRuntimeView } from "../../shared/harness/contracts.js";
import type { MessageId, Translate } from "../../shared/i18n/messages.js";
import { setMessageHtml } from "../i18n/index.js";
import { reasoningLabel } from "../runtime-models/reasoning-label.js";
import { mountReasoningSlider } from "../runtime-models/reasoning-slider.js";

import type { RuntimeDraft } from "./settings-drafts.js";

interface PingView {
  testing: boolean;
  recover: boolean;
  result?: HarnessPingResult;
}
interface RuntimeEdit {
  runtime?: HarnessRuntimeView;
  value: RuntimeDraft;
}
interface ViewState {
  catalog: HarnessCatalog | null;
  edit?: RuntimeEdit;
  busy: boolean;
  message: string;
  loadFailed: boolean;
  pendingCreation: boolean;
  ping(id: string): PingView;
}

function pingResult(t: Translate, result: HarnessPingResult) {
  const status = t(
    result.status === "complete"
      ? "harness.pingPassed"
      : result.status === "uncertain"
        ? "harness.pingUncertain"
        : "harness.pingFailed",
    { seconds: (result.elapsedMs / 1000).toFixed(1) },
  );
  const error = result.error
    ? t(`harness.error${result.error[0]!.toUpperCase()}${result.error.slice(1)}` as MessageId)
    : "";
  return `<div class="harness-ping-result" role="status"><strong>${escapeHtml(status)}</strong>${result.reply ? `<p>${escapeHtml(result.reply)}</p>` : ""}${error ? `<p>${escapeHtml(error)}</p>` : ""}</div>`;
}

function runtimeList(t: Translate, catalog: HarnessCatalog, ping: ViewState["ping"], pending: boolean) {
  const rows = catalog.runtimes.map((runtime) => {
    const { testing, recover, result } = ping(runtime.id);
    const action = testing
      ? "harness.pinging"
      : recover
        ? "harness.pingRecover"
        : result
          ? "harness.pingAgain"
          : "harness.ping";
    return `<div class="harness-runtime-row"><button type="button" class="composer-settings-row" data-runtime-id="${escapeHtml(runtime.id)}"><span><strong>${escapeHtml(runtime.name)}</strong><small>${escapeHtml(t(`harness.${runtime.status}`))}${runtime.isDefault ? ` · ${escapeHtml(t("harness.default"))}` : ""}</small></span></button><button type="button" class="wb-button" data-harness-ping="${escapeHtml(runtime.id)}" ${runtime.enabled ? "" : "data-runtime-disabled disabled"} aria-label="${escapeHtml(t("harness.pingNamed", { name: runtime.name, action: t(action) }))}">${escapeHtml(t(action))}</button>${result && !recover ? pingResult(t, result) : ""}</div>`;
  });
  return `<p>${escapeHtml(t("harness.connectionHint"))}</p><p class="harness-hint">${escapeHtml(t("harness.pingHint"))}</p><div class="harness-runtime-list">${rows.join("")}</div><button type="button" class="wb-button" data-harness-add>${escapeHtml(t(pending ? "harness.retryCreation" : "harness.add"))}</button><p class="harness-hint">${escapeHtml(t("harness.defaultHint"))}</p>`;
}

function runtimeForm(
  t: Translate,
  catalog: HarnessCatalog,
  { runtime, value }: RuntimeEdit,
  busy: boolean,
  pending: boolean,
) {
  const label = (id: MessageId) => escapeHtml(t(id));
  const field = (caption: MessageId, control: string) =>
    `<label class="wb-field"><span>${label(caption)}</span>${control}</label>`;
  const option = (id: string, name: string, current: string) =>
    `<option value="${escapeHtml(id)}"${id === current ? " selected" : ""}>${escapeHtml(name)}</option>`;
  const models = runtime ? runtimeModels(runtime) : [];
  const hasModel = models.some((model) => model.id === value.model);
  return `<button type="button" class="wb-button" data-harness-back>${label("harness.back")}</button><form class="wb-form harness-form">${field("harness.name", `<input name="runtimeName" maxlength="80" required value="${escapeHtml(value.name)}">`)}${field("harness.profile", `<select name="profileId" ${runtime ? "disabled" : ""}>${catalog.profiles.map((profile) => option(profile.id, profile.name, value.profileId)).join("")}</select>`)}<p class="harness-hint">${label("harness.accountHint")}</p>${field("harness.model", `<select name="model">${option("", t("harness.automatic"), value.model)}${models.map((model) => option(model.id, model.label, value.model)).join("")}${value.model && !hasModel ? option(value.model, value.model, value.model) : ""}</select>`)}<div class="wb-field"><input type="hidden" name="effort"><div data-runtime-effort-slider></div></div><label class="wb-choice"><input type="checkbox" name="enabled" ${value.enabled ? "checked" : ""}>${label("harness.enabled")}</label><label class="wb-choice"><input type="checkbox" name="botEnabled" ${value.botEnabled ? "checked" : ""}>${label("harness.botEnabled")}</label>${runtime?.botSupported === false ? `<p class="harness-hint">${label("harness.botUnsupported")}</p>` : ""}<label class="wb-choice"><input type="checkbox" name="makeDefault" ${value.makeDefault ? "checked" : ""}>${label("harness.makeDefault")}</label><p class="harness-hint">${label("harness.inheritedWorkspace")}</p><div class="harness-actions">${runtime && !runtime.isDefault ? `<button class="wb-button danger" type="button" data-harness-remove>${label("harness.remove")}</button>` : ""}${runtime ? `<button type="button" class="wb-button" data-harness-probe>${label(busy ? "harness.checking" : "harness.probe")}</button>` : ""}<button class="wb-button primary" type="submit">${label(pending ? "harness.retryCreation" : "harness.save")}</button></div>${runtime?.isDefault ? `<p class="harness-hint">${label("harness.removeDefaultHint")}</p>` : ""}</form>`;
}

function bindReasoningSlider(host: HTMLElement, t: Translate, { runtime, value }: RuntimeEdit, busy: boolean) {
  const efforts = runtime && runtimeModels(runtime).find((model) => model.id === value.model)?.efforts;
  const effort = host.querySelector<HTMLInputElement>('[name="effort"]')!;
  effort.value = value.effort;
  const options = [
    { id: "", label: t("harness.automatic") },
    ...(efforts ?? []).map((option) => ({ id: option.id, label: reasoningLabel(option.id, t, option.label) })),
  ];
  if (value.effort && !efforts?.some((option) => option.id === value.effort)) {
    options.push({ id: value.effort, label: reasoningLabel(value.effort, t) });
  }
  mountReasoningSlider(
    host.querySelector<HTMLElement>("[data-runtime-effort-slider]")!,
    options,
    value.effort,
    t("harness.effort"),
    (selected) => {
      value.effort = effort.value = selected;
    },
    busy || !value.model,
  );
}

export function renderHarnessSettings(
  host: HTMLElement,
  t: Translate,
  { catalog, edit, busy, message, loadFailed, pendingCreation, ping }: ViewState,
) {
  const frozen = pendingCreation && edit !== undefined && !edit.runtime;
  const content = catalog
    ? edit
      ? runtimeForm(t, catalog, edit, busy, frozen)
      : runtimeList(t, catalog, ping, pendingCreation)
    : loadFailed
      ? `<button type="button" class="wb-button" data-harness-retry>${escapeHtml(t("common.retry"))}</button>`
      : `<p role="status">${escapeHtml(t("settings.pageLoading"))}</p>`;
  setMessageHtml(
    host,
    `<section class="harness-settings"><header class="settings-page-heading"><h1>${escapeHtml(t("harness.title"))}</h1></header>${message ? `<p role="status" class="harness-feedback">${escapeHtml(message)}</p>` : ""}${pendingCreation && !busy ? `<p class="harness-hint" role="status">${escapeHtml(t("harness.creationPending"))}</p>` : ""}${content}</section>`,
  );
  for (const button of host.querySelectorAll<HTMLButtonElement>("button")) {
    button.disabled = busy || button.hasAttribute("data-runtime-disabled");
  }
  if (busy || frozen) {
    for (const control of host.querySelectorAll<HTMLInputElement | HTMLSelectElement>("input,select"))
      control.disabled = true;
  }
  if (edit && catalog) bindReasoningSlider(host, t, edit, busy || frozen);
}

export function captureRuntimeDraft(host: HTMLElement, draft: RuntimeDraft) {
  const form = host.querySelector<HTMLFormElement>(".harness-form");
  if (!form) return;
  draft.name = form.querySelector<HTMLInputElement>('[name="runtimeName"]')!.value;
  draft.profileId = form.querySelector<HTMLSelectElement>('[name="profileId"]')!.value;
  draft.model = form.querySelector<HTMLSelectElement>('[name="model"]')!.value;
  draft.effort = form.querySelector<HTMLInputElement>('[name="effort"]')!.value;
  draft.enabled = form.querySelector<HTMLInputElement>('[name="enabled"]')!.checked;
  draft.botEnabled = form.querySelector<HTMLInputElement>('[name="botEnabled"]')!.checked;
  draft.makeDefault = form.querySelector<HTMLInputElement>('[name="makeDefault"]')!.checked;
}
