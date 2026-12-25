import { escapeHtml as e } from "../../shared/html.js";
import { runtimeModels } from "../../shared/harness/runtime-selection.js";
import type { HarnessCatalog } from "../../shared/harness/contracts.js";
import type { Translate } from "../../shared/i18n/messages.js";
import { codexIcon } from "../core/codex-icons.js";
import { setMessageHtml } from "../i18n/index.js";
import { reasoningLabel } from "../runtime-models/reasoning-label.js";
import { mountReasoningSlider } from "../runtime-models/reasoning-slider.js";
import { busyIndicator } from "../ui/busy-indicator.js";
import type { RuntimeDraft } from "./settings-drafts.js";
import { runtimeForm, type RuntimeEdit } from "./settings-form-view.js";
import { runtimeList, type PingView } from "./settings-list-view.js";
import { connectionSource, runtimeDefault, runtimeMark, runtimeStatus, sourceLabel } from "./settings-presentation.js";

interface ViewState {
  catalog: HarnessCatalog | null;
  edit?: RuntimeEdit;
  busy: boolean;
  message: string;
  loadFailed: boolean;
  pendingCreation: boolean;
  ping(id: string): PingView;
}

function heading(t: Translate, catalog: HarnessCatalog | null, edit: RuntimeEdit | undefined, pending: boolean) {
  if (!edit || !catalog)
    return `<header class="settings-page-heading harness-page-heading"><div><h1 tabindex="-1">${e(t("harness.title"))}</h1><p>${e(t("harness.settingsDescription"))}</p></div>${catalog ? `<button type="button" class="wb-button primary harness-add-button" data-harness-add>${codexIcon("plus")}<span>${e(t(pending ? "harness.retryCreation" : "harness.add"))}</span></button>` : ""}</header>`;
  const { runtime, value } = edit;
  const profile = catalog.profiles.find((item) => item.id === value.profileId);
  return `<button type="button" class="harness-back-button" data-harness-back>${codexIcon("arrowLeft")}${e(t("harness.back"))}</button><header class="settings-page-heading harness-page-heading harness-detail-heading"><div class="harness-detail-identity">${runtimeMark(runtime ?? profile)}<div><h1 tabindex="-1">${e(runtime?.name || t("harness.add"))}</h1><div class="harness-detail-meta">${runtime ? `<span>${e(t("harness.editRuntime"))}</span>` : ""}${profile ? `<span>${e(t(sourceLabel(connectionSource(profile))))}</span>` : ""}${runtimeDefault(t, runtime)}</div></div></div>${runtime ? runtimeStatus(t, runtime) : ""}</header>`;
}
function bindReasoningSlider(host: HTMLElement, t: Translate, { runtime, preview, value }: RuntimeEdit, busy: boolean) {
  runtime ??= preview;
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
      : runtimeList(t, catalog, ping)
    : loadFailed
      ? `<div class="harness-empty"><button type="button" class="wb-button" data-harness-retry>${e(t("common.retry"))}</button></div>`
      : `<p class="harness-loading" role="status">${busyIndicator}${e(t("settings.pageLoading"))}</p>`;
  setMessageHtml(
    host,
    `<section class="harness-settings" aria-busy="${busy}">${heading(t, catalog, edit, pendingCreation)}${message ? `<p role="status" class="harness-feedback">${e(message)}</p>` : ""}${pendingCreation && !busy ? `<p class="harness-creation-pending" role="status">${e(t("harness.creationPending"))}</p>` : ""}${content}</section>`,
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
  draft.modelConnectorId = form.querySelector<HTMLSelectElement>('[name="modelConnectorId"]')?.value || undefined;
  draft.model = form.querySelector<HTMLSelectElement>('[name="model"]')!.value;
  draft.effort = form.querySelector<HTMLInputElement>('[name="effort"]')!.value;
  draft.enabled = form.querySelector<HTMLInputElement>('[name="enabled"]')!.checked;
  draft.botEnabled = form.querySelector<HTMLInputElement>('[name="botEnabled"]')!.checked;
  const creation = form.querySelector<HTMLInputElement>('[name="creationEnabled"]');
  const image = form.querySelector<HTMLInputElement>('[name="creationImageUnderstanding"]');
  draft.creationEnabled = creation && !creation.disabled ? creation.checked : undefined;
  if (!image?.disabled) draft.creationImageUnderstanding = image?.checked;
  draft.makeDefault = form.querySelector<HTMLInputElement>('[name="makeDefault"]')!.checked;
}
