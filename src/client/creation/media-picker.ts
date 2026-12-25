import type {
  CreationMediaChoice,
  CreationMediaExecutor,
  CreationMediaKind,
} from "../../shared/creation/media-executors.js";
import type { MessageId, Translate } from "../../shared/i18n/messages.js";
import { escapeHtml as e } from "../../shared/html.js";
import { codexIcon } from "../core/codex-icons.js";
import { executorIcon } from "../executors/executor-brands.js";
import {
  boundExecutorPreset,
  categoryLabels,
  providerName,
  type ExecutorCatalog,
} from "../executors/executor-catalog.js";
import { localizeAttribute, localizeText, setMessageHtml } from "../i18n/index.js";
import { ModalDialog } from "../ui/modal-dialog.js";
import { syncComposerPanelViewport } from "../ui/composer-panel-viewport.js";

export const executorFieldLabel = {
  image: "creation.mediaImageExecutor",
  video: "creation.mediaVideoExecutor",
} as const;

export function mediaExecutorBrand(executor: CreationMediaExecutor, catalog?: ExecutorCatalog) {
  const preset =
    boundExecutorPreset(catalog, executor) ?? catalog?.presets.find((entry) => entry.id === executor.preset);
  return preset?.provider ?? (preset?.transport === "cli" ? "cli" : undefined);
}

type PickerView = {
  catalog?: ExecutorCatalog;
  loading: boolean;
  failed: boolean;
  kind?: CreationMediaKind;
  native: boolean;
  selected?: CreationMediaChoice;
  explicit: boolean;
};

function executorRow(t: Translate, catalog: ExecutorCatalog, executor: CreationMediaExecutor, selected: boolean) {
  const preset = boundExecutorPreset(catalog, executor);
  const model = preset?.models.find((entry) => entry.id === executor.model)?.name ?? executor.model;
  const details = [preset && providerName(t, preset), model].filter(Boolean).join(" · ");
  const unavailable = !!executor.credentialUnavailable || !!executor.versionUnavailable;
  const status = executor.versionUnavailable
    ? "creation.executorVersionUnavailable"
    : executor.credentialUnavailable
      ? "creation.mediaExecutorUnavailable"
      : executor.status === "connected"
        ? "creation.executorConnected"
        : "creation.mediaUnverified";
  return `<button type="button" class="composer-add-document-row" data-media-choice="${e(executor.id)}" aria-pressed="${selected}" ${unavailable ? "disabled" : ""}>
    ${executorIcon(mediaExecutorBrand(executor, catalog))}
    <span><strong data-i18n-ignore>${e(executor.name)}</strong>${details ? `<small data-i18n-ignore>${e(details)}</small>` : ""}<small>${e(t(status))}</small></span>
    ${selected ? codexIcon("check") : ""}
  </button>`;
}

function modelPicker(t: Translate, view: PickerView) {
  const { selected, catalog } = view;
  if (selected?.source !== "executor") return "";
  const executor = catalog?.executors.find((item) => item.id === selected.executorId);
  if (!executor || executor.model) return "";
  const models = boundExecutorPreset(catalog, executor)?.models ?? [];
  if (models.length < 2) return "";
  const options = models
    .map(
      (model) =>
        `<option value="${e(model.id)}" ${(selected.model ?? models[0]?.id) === model.id ? "selected" : ""} data-i18n-ignore>${e(model.name)}</option>`,
    )
    .join("");
  return `<label class="wb-field"><span>${e(t("creation.mediaModel"))}</span><select data-media-model>${options}</select></label>`;
}

function pickerMarkup(t: Translate, view: PickerView) {
  if (!view.native && view.loading && !view.catalog) return `<p role="status">${e(t("creation.mediaLoading"))}</p>`;
  const failure = `<div role="status"><p>${e(t("creation.mediaLoadFailed"))}</p><button class="wb-button" type="button" data-media-reload>${e(t("common.retry"))}</button></div>`;
  if (view.failed && !view.native) return failure;
  const { catalog, selected } = view;
  const kinds: readonly CreationMediaKind[] = view.kind ? [view.kind] : ["image", "video"];
  return (
    kinds
      .map((kind) => {
        const options = view.failed ? [] : (catalog?.executors.filter((executor) => executor.kind === kind) ?? []);
        const native = kind === "image" && view.native;
        const nativeSelected = selected?.source === "harness";
        const nativeRow = native
          ? `<button type="button" class="composer-add-document-row" data-media-choice="harness" aria-pressed="${nativeSelected}">
      ${executorIcon("harness")}<span><strong>${e(t("creation.mediaNativeImage"))}</strong></span>${nativeSelected ? codexIcon("check") : ""}
    </button>`
          : "";
        const rows = options
          .map((executor) =>
            executorRow(t, catalog!, executor, selected?.source === "executor" && selected.executorId === executor.id),
          )
          .join("");
        return `<section class="creation-executor-group">
      ${view.kind ? "" : `<h3>${e(t(categoryLabels[kind]))}</h3>`}
      ${nativeRow}${view.failed ? failure : rows}
      ${!native && !rows ? `<p class="session-caption">${e(t(catalog?.configured === false ? "creation.mediaWorkerUnavailable" : "creation.mediaEmpty"))}</p>` : ""}
      ${!view.failed && catalog?.configured !== false ? `<button class="wb-button" type="button" data-media-add="${kind}">${codexIcon("plus")}${e(t("creation.mediaConfigureExecutor"))}</button>` : ""}
    </section>`;
      })
      .join("") +
    modelPicker(t, view) +
    (view.explicit
      ? `<button class="wb-button" type="button" data-media-choice="">${e(t(view.kind === "video" ? "creation.mediaVideoComposition" : "creation.mediaAutomaticSource"))}</button>`
      : "")
  );
}

export function createCreationExecutorPicker(
  t: Translate,
  actions: {
    choose(id: string): void;
    model(id: string): void;
    configure(kind: CreationMediaKind, trigger: HTMLElement): void;
    reload(): void;
  },
) {
  const modal = new ModalDialog("workbench-dialog composer-panel creation-executor-picker");
  const dialog = modal.element;
  const title = "creation-executors-" + crypto.randomUUID();
  dialog.setAttribute("aria-labelledby", title);
  setMessageHtml(
    dialog,
    `<header class="composer-panel-heading">
    <h2 tabindex="-1" id="${title}"></h2>
    <button class="composer-panel-action" type="button" data-media-close>${codexIcon("x")}</button>
    </header><div class="creation-executor-scroll" data-media-options></div>`,
  );
  const heading = dialog.querySelector("h2")!;
  const closeButton = dialog.querySelector<HTMLButtonElement>("[data-media-close]")!;
  const content = dialog.querySelector<HTMLElement>("[data-media-options]")!;
  let opener: HTMLElement | null = null;
  let markup = "";
  const sync = () => syncComposerPanelViewport(dialog);
  function close(restore = true) {
    modal.close();
    window.visualViewport?.removeEventListener("resize", sync);
    window.removeEventListener("resize", sync);
    if (restore) modal.restoreFocus();
    opener = null;
  }
  modal.interceptCancel(() => close());
  modal.dismissBackdrop(() => close());
  closeButton.onclick = () => close();
  content.onchange = (event) => {
    if (event.target instanceof HTMLSelectElement && event.target.hasAttribute("data-media-model"))
      actions.model(event.target.value);
  };
  content.onclick = (event) => {
    const button = (event.target as Element).closest("button");
    if (!button) return;
    if (button.hasAttribute("data-media-reload")) actions.reload();
    else if (button.dataset.mediaChoice !== undefined) {
      actions.choose(button.dataset.mediaChoice);
      close();
    } else if (opener && button.dataset.mediaAdd) {
      const trigger = opener;
      close(false);
      actions.configure(button.dataset.mediaAdd as CreationMediaKind, trigger);
    }
  };
  return {
    close,
    show(trigger: HTMLElement) {
      opener = trigger;
      sync();
      modal.show({ returnFocus: trigger, initialFocus: heading });
      window.visualViewport?.addEventListener("resize", sync);
      window.addEventListener("resize", sync);
    },
    update(view: PickerView) {
      if (!dialog.open) return;
      const label: MessageId = view.kind ? executorFieldLabel[view.kind] : "creation.mediaSettings";
      localizeText(heading, label, undefined, t);
      localizeAttribute(closeButton, "aria-label", "common.close", undefined, t);
      const next = pickerMarkup(t, view);
      if (markup !== next) {
        markup = next;
        const focused = document.activeElement;
        setMessageHtml(content, next);
        if (focused instanceof HTMLElement && !focused.isConnected) {
          const retained = focused.hasAttribute("data-media-model")
            ? content.querySelector<HTMLElement>("[data-media-model]")
            : null;
          (retained ?? heading).focus({ preventScroll: true });
        }
      }
    },
  };
}
