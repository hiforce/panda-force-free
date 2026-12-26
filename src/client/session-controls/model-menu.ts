import type { DataView } from "../../shared/data-view.js";
import type { EngineModel } from "../../shared/engine/types.js";
import type { MessageId, Translate } from "../../shared/i18n/messages.js";
import type { EnvironmentPort } from "../contracts/runtime-ports.js";
import type { StateReader } from "../contracts/ownership.js";
import { codexIcon } from "../core/codex-icons.js";
import { findElement, requireElement } from "../core/dom.js";
import { messageAttributes, messageHtml, setMessageHtml } from "../i18n/index.js";
import { mountReasoningSlider } from "../runtime-models/reasoning-slider.js";
import { bindMenuDismiss, focusMenuSelection, mountSessionMenu, restoreSessionMenu } from "../ui/composer-menu.js";

interface SessionModelMenuOptions {
  t: Translate;
  escapeHtml: EnvironmentPort["escapeHtml"];
  state: Pick<StateReader<"models">, "models" | "selectedModel" | "modelLoadStatus">;
  reasoningLabel(value: string): string;
  modelDisplay(model?: DataView<EngineModel>): string;
  selectedModel(): DataView<EngineModel> | undefined;
  chooseModel(id: string): void;
  chooseEffort(value: string, dismiss: boolean): void;
  closePermissionMenu(): void;
  openModelPicker(): boolean;
  reloadModels(): Promise<boolean>;
}

export function createSessionModelMenu({
  t,
  escapeHtml,
  state,
  reasoningLabel,
  modelDisplay,
  selectedModel,
  chooseModel,
  chooseEffort,
  closePermissionMenu,
  openModelPicker,
  reloadModels,
}: SessionModelMenuOptions) {
  let modelMenuBack: (() => void) | null = null;
  let modelMenuTrigger = requireElement("#modelButton");
  function menuTitle(text: MessageId, back = false) {
    return `<div class="model-menu-title-row composer-panel-heading">${back ? `<button type="button" class="model-menu-back composer-panel-action" id="modelMenuBack" aria-label="Back" data-pf-aria-label="common.back">${codexIcon("chevronLeft")}</button>` : ""}<div class="model-menu-title">${messageHtml(text, undefined, t)}</div><button type="button" class="session-menu-close composer-panel-action" ${messageAttributes("aria-label", "common.close", undefined, t)}>${codexIcon("x")}</button></div>`;
  }
  function renderModelMenuMain() {
    const menu = requireElement("#modelMenu");
    if (!state.models.length) {
      setMessageHtml(
        menu,
        `${menuTitle("common.selectModel", Boolean(modelMenuBack))}<div class="model-menu-title-row" role="status">${messageHtml(state.modelLoadStatus === "error" ? "errors.couldNotLoadModels" : "common.loadingModels", undefined, t)}</div>${state.modelLoadStatus === "error" ? `<button class="model-option" type="button" id="retryModels">${messageHtml("sessions.retryLoadingModels", undefined, t)}</button>` : ""}`,
      );
      bindModelMenuBack(menu);
      findElement("#retryModels", menu)?.addEventListener("click", () => reloadModels());
      return;
    }
    const model = selectedModel(),
      effort = requireElement("#effortSelect");
    setMessageHtml(
      menu,
      `<div class="model-menu-view model-menu-view-main">${menuTitle("sessionview.modelReasoning", Boolean(modelMenuBack))}<div class="model-reasoning-slider" data-model-menu-efforts></div><div class="model-menu-separator"></div><button type="button" class="model-submenu-button" id="modelSubmenuButton"><span><span data-pf-message="common.model">Model</span></span><span class="model-submenu-value">${escapeHtml(modelDisplay(model))}</span>${codexIcon("chevronRight")}</button></div>`,
    );
    mountReasoningSlider(
      requireElement("[data-model-menu-efforts]", menu),
      [...effort.options].map((option) => ({ id: option.value, label: reasoningLabel(option.value) })),
      effort.value,
      t("common.reasoningEffort"),
      (value) => chooseEffort(value, false),
    );
    requireElement("#modelSubmenuButton", menu).onclick = () => {
      renderModelSubmenu();
      focusMenuSelection(menu);
    };
    bindModelMenuBack(menu);
  }
  function bindModelMenuBack(menu: HTMLElement) {
    findElement("#modelMenuBack", menu)?.addEventListener("click", () => {
      closeModelMenu();
      modelMenuBack?.();
    });
  }
  function renderModelSubmenu() {
    const menu = requireElement("#modelMenu");
    setMessageHtml(
      menu,
      `<div class="model-menu-view model-menu-view-models">${menuTitle("common.model", true)}<div class="model-menu-list model-list" role="menu" ${messageAttributes("aria-label", "common.selectModel", undefined, t)}></div></div>`,
    );
    requireElement("#modelMenuBack", menu).onclick = () => {
      renderModelMenuMain();
      focusMenuSelection(menu);
    };
    const list = requireElement(".model-list", menu);
    for (const model of state.models) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "model-option";
      button.role = "menuitemradio";
      button.dataset.model = model.model;
      button.setAttribute("aria-checked", String(model.model === state.selectedModel));
      setMessageHtml(
        button,
        `<span class="model-option-copy"><strong>${escapeHtml(modelDisplay(model))}</strong>${model.description ? `<small>${escapeHtml(model.description)}</small>` : ""}</span><span class="model-check">${model.model === state.selectedModel ? codexIcon("check") : ""}</span>`,
      );
      button.onclick = () => chooseModel(model.model);
      list.append(button);
    }
  }
  function openModelMenu(view = "main", back: (() => void) | null = null) {
    closePermissionMenu();
    if (openModelPicker()) return;
    modelMenuBack = back;
    modelMenuTrigger = requireElement("#modelButton").getClientRects().length
      ? requireElement("#modelButton")
      : requireElement("#composerSettingsButton");
    if (view === "models") renderModelSubmenu();
    else renderModelMenuMain();
    requireElement("#modelMenu").hidden = false;
    mountSessionMenu(requireElement("#modelMenu"), modelMenuTrigger, closeModelMenu);
    modelMenuTrigger.setAttribute("aria-expanded", "true");
    focusMenuSelection(requireElement("#modelMenu"));
  }
  function toggleModelMenu() {
    const menu = requireElement("#modelMenu");
    if (menu.hidden) {
      if (state.modelLoadStatus === "error") reloadModels();
      openModelMenu();
    } else closeModelMenu();
  }
  function closeModelMenu() {
    const menu = requireElement("#modelMenu");
    menu.hidden = true;
    restoreSessionMenu(menu);
    requireElement("#modelButton").setAttribute("aria-expanded", "false");
    modelMenuTrigger.setAttribute("aria-expanded", "false");
  }
  function bindModelMenu() {
    bindMenuDismiss(requireElement("#modelMenu"), () => modelMenuTrigger, closeModelMenu);
    requireElement("#modelButton").addEventListener("click", toggleModelMenu);
  }

  return { renderModelMenuMain, openModelMenu, closeModelMenu, bindModelMenu };
}
