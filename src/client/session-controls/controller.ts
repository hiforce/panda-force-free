import type { DataView } from "../../shared/data-view.js";
import type { EngineModel } from "../../shared/engine/types.js";
import type { EnvironmentPort, NoticesPort, TransportPort } from "../contracts/features.js";
import type { StateReader, StateWriter } from "../contracts/ownership.js";
import { requireElement as $ } from "../core/dom.js";
import { reasoningLabel as runtimeReasoningLabel } from "../runtime-models/reasoning-label.js";
import { supportedEffort } from "../../shared/engine/runtime-selection.js";
import { createSessionPermissionControls } from "./permissions.js";
import { createSessionModelMenu } from "./model-menu.js";
import { renderContextUsage as renderUsage } from "./context-usage.js";
import { createSessionModelPreferences, type SessionSettingsMessage } from "./model-preferences.js";
import { renderEffortOptions, sessionControlSnapshot } from "./view.js";
import { createModelCatalogLoader } from "./model-loader.js";
import { createTaskCompletionNotifications } from "./notifications.js";
import { errorCode, errorMessage } from "../../shared/errors.js";
import { localizeAttribute, setOpaqueText } from "../i18n/index.js";
import { selectModelState } from "../runtime-models/catalog.js";
const modelEfforts = (model: DataView<EngineModel> | undefined) =>
  model && (model.supportedReasoningEfforts || []).map((item) => item.reasoningEffort).filter(Boolean);

interface SessionControlsOptions extends Pick<EnvironmentPort, "t" | "escapeHtml"> {
  state: StateReader<"models">;
  mutations: StateWriter<"models">;
  transport: Pick<TransportPort, "rpc" | "postBridge">;
  notices: Pick<NoticesPort, "toast" | "addPersistentError">;
  onSettingsChanged?(): void;
  onModelsLoaded?(): void;
  catalogScope?(): string;
  sessionModelContext(threadId: string): string | null;
  openModelPicker?(): boolean;
}

/**
 * Session controls: model/effort selection with per-thread overrides, the
 * model and permission menus, permission profiles/policies, task-completed
 * notifications and the full-access confirmation dialog. Owns its control
 * DOM events; transport and app surfaces are injected.
 */
export function createSessionControls({
  t,
  state,
  transport,
  escapeHtml,
  notices,
  mutations,
  onSettingsChanged = () => {},
  onModelsLoaded = () => {},
  catalogScope = () => "codex",
  sessionModelContext,
  openModelPicker = () => false,
}: SessionControlsOptions) {
  const toast: NoticesPort["toast"] = (...args) => notices.toast(...args);
  const { syncTaskNotifySettings, setTaskNotifyEnabled, maybeNotifyTaskCompleted } = createTaskCompletionNotifications({
    $,
    t,
    threads: () => state.threads,
    toast,
  });
  const preferences = createSessionModelPreferences({
    state,
    context: catalogScope,
    writeSession: (id, value) => mutations.collection("sessionSettings").set(id, value),
  });
  const { renderModelMenuMain, openModelMenu, closeModelMenu, bindModelMenu } = createSessionModelMenu({
    t,
    escapeHtml,
    state,
    reasoningLabel: (value) => reasoningLabel(value),
    modelDisplay,
    selectedModel,
    chooseModel,
    chooseEffort,
    closePermissionMenu: () => closePermissionMenu(),
    openModelPicker,
    reloadModels: () => loadModels(),
  });
  const captureTurnModelReceipt: import("../contracts/features.js").ModelsPort["captureTurnModelReceipt"] = (
    threadId,
    selection,
  ) => preferences.captureReceipt(threadId, selection, sessionModelContext, modelEfforts(selectedModel()));
  const reasoningLabel = (value: unknown) => runtimeReasoningLabel(value, t);
  function updateModelLoadUi() {
    syncModelLabel();
    $("#modelButton").setAttribute("aria-busy", String(state.modelLoadStatus === "loading" && !state.models.length));
    if (!$("#modelMenu").hidden) renderModelMenuMain();
  }
  const loadModels = createModelCatalogLoader({
    context: catalogScope,
    contextChanged: () => {
      mutations.set("models", []);
      mutations.set("selectedModel", "");
    },
    request: (signal: AbortSignal) =>
      transport.postBridge(
        "/api/rpc",
        { id: mutations.update("rpcId", (value) => value + 1, true), method: "model/list", params: { limit: 50 } },
        signal,
      ),
    setStatus: (status: StateReader<"models">["modelLoadStatus"]) => mutations.set("modelLoadStatus", status),
    changed: updateModelLoadUi,
    accept: (models) => {
      mutations.set(
        "models",
        models.map((model) => ({ ...model, id: typeof model.id === "string" && model.id ? model.id : model.model })),
      );
      renderModels();
      onModelsLoaded();
    },
    failed: (error: unknown) =>
      notices.addPersistentError(
        errorCode(error) === "model_catalog_timeout"
          ? { messageId: "errors.modelLoadTimedOut" }
          : errorMessage(error, t("errors.couldNotLoadModels")),
        { key: "model-load" },
      ),
  });
  function modelDisplay(model: DataView<EngineModel> | undefined = undefined, stripPrefix = false) {
    const value = String(model?.displayName || model?.model || state.selectedModel || "Select model").trim();
    if (!stripPrefix) return value;
    return value.replace(/^GPT-/i, "").trim() || value;
  }
  function selectedModel() {
    return state.models.find((x) => x.model === state.selectedModel);
  }
  function renderModels() {
    mutations.set("modelLoadStatus", "ready");
    $("#modelButton").setAttribute("aria-busy", "false");
    const session = preferences.readSession(),
      local = preferences.readLocal(),
      saved = local?.model || session?.model || preferences.savedModel() || undefined,
      selection = selectModelState(state.models, saved);
    mutations.set("selectedModel", selection.model);
    updateEfforts(
      local?.effort || session?.effort || session?.reasoningEffort || selection.effort,
      Boolean(local?.effort || session?.effort || session?.reasoningEffort),
    );
    syncModelLabel();
    renderModelMenuMain();
  }
  function applySessionSettings(threadId: string, settings: SessionSettingsMessage = {}) {
    const session = preferences.applyRemote(threadId, settings);
    if (!session || state.active?.id !== threadId || !state.models.length) return;
    const local = preferences.readLocal();
    const selected = local?.model || session.model;
    if (selected && state.models.some((item) => item.model === selected)) mutations.set("selectedModel", selected);
    updateEfforts(local?.effort || session.effort, true);
    syncModelLabel();
    renderModelMenuMain();
  }
  function chooseModel(model: string, keepOpen = false) {
    const previous = $("#effortSelect").value;
    mutations.set("selectedModel", model);
    updateEfforts(previous, false, state.active?.id ? previous : undefined);
    preferences.chooseModel(model, $("#effortSelect").value);
    syncModelLabel();
    if (keepOpen) renderModelMenuMain();
    else closeModelMenu();
    toast(t("common.modelChanged", { model: modelDisplay(selectedModel()) }));
  }
  function syncModelLabel() {
    const model = selectedModel();
    setOpaqueText(
      $("#modelLabel"),
      state.models.length
        ? modelDisplay(model, true)
        : t(state.modelLoadStatus === "error" ? "common.modelLoadFailedRetry" : "common.loadingModels"),
    );
    setOpaqueText($("#effortLabel"), state.models.length ? reasoningLabel($("#effortSelect").value) : "");
    syncModelDescription();
    onSettingsChanged();
  }
  function syncModelDescription() {
    const values = {
      model: state.models.length
        ? modelDisplay(selectedModel())
        : t(state.modelLoadStatus === "error" ? "common.modelLoadFailedRetry" : "common.loadingModels"),
      level: reasoningLabel($("#effortSelect").value),
    };
    for (const attribute of ["aria-label", "title"])
      localizeAttribute($("#modelButton"), attribute, "common.modelAndReasoningSetting", values, t);
  }
  function updateEfforts(preferred?: string, preferPreferred = false, savedOverride?: string) {
    const model = selectedModel(),
      effort = $("#effortSelect");
    const values = modelEfforts(model) || [],
      local = preferences.readLocal(),
      saved =
        savedOverride ??
        (local?.model === state.selectedModel ? local?.effort : preferences.savedEffort(state.selectedModel)),
      preferredValue = (preferPreferred ? [preferred, saved] : [saved, preferred]).find(
        (value): value is string => typeof value === "string" && values.includes(value),
      ),
      selected = supportedEffort(values, preferredValue, model?.defaultReasoningEffort || "");
    renderEffortOptions(effort, values, selected);
    setOpaqueText($("#effortLabel"), reasoningLabel(effort.value));
    syncModelDescription();
  }
  const renderContextUsage = () =>
    renderUsage($("#contextUsage"), state.active?.id ? state.tokenUsage.get(state.active.id) : undefined, t);
  function chooseEffort(value: string, dismiss = true) {
    const effort = $("#effortSelect");
    if (![...effort.options].some((option) => option.value === value)) return;
    effort.value = value;
    setOpaqueText($("#effortLabel"), reasoningLabel(value));
    syncModelDescription();
    preferences.chooseEffort(state.selectedModel, value);
    if (dismiss) {
      closeModelMenu();
      toast(t("common.reasoningLevel", { level: reasoningLabel(value) }));
    }
  }
  const {
    closePermissionMenu,
    loadPermissionProfiles,
    permissionThreadPolicy,
    permissionTurnPolicy,
    renderPermissionMenu,
    selectedPermission,
    setPermissionMode,
    setPermissionProfiles,
    setPermissionVisibility,
    syncPermissionControl,
    syncPermissionSettings,
    applyPermissionSelection,
    confirmFullAccessSelection,
    permissionsView,
    openPermissionMenu,
  } = createSessionPermissionControls({
    t,
    state,
    listProfiles: async (cwd) => (await transport.rpc("permissionProfile/list", { cwd, limit: 100 })).data,
    toast,
    mutations,
    onSettingsChanged,
    closeModelMenu,
    syncTaskNotifySettings,
  });
  bindModelMenu();
  const taskNotifyToggle = $("#settingsTaskNotifyToggle");
  taskNotifyToggle.onchange = () => setTaskNotifyEnabled(taskNotifyToggle.checked);
  const sessionControlView = () =>
    sessionControlSnapshot(state, $("#effortSelect").value, modelDisplay, reasoningLabel, permissionsView());
  function applyModelSelection(sessionId: string, model: string, effort: string) {
    const view = sessionControlView();
    if (!sessionId || view.sessionId !== sessionId) throw new Error(t("sessionview.sessionChanged"));
    const selected = view.models.find((item) => item.id === model);
    if (!selected || (effort && !selected.efforts.some((item) => item.id === effort)))
      throw new Error(t("errors.couldNotLoadModels"));
    chooseModel(model, true);
    chooseEffort(effort);
  }

  return {
    sessionControlView,
    applyModelSelection,
    applyPermissionSelection,
    confirmFullAccessSelection,
    applySessionSettings,
    closeModelMenu,
    closePermissionMenu,
    captureTurnModelReceipt,
    loadModels,
    loadPermissionProfiles,
    maybeNotifyTaskCompleted,
    modelDisplay,
    openModelMenu,
    openPermissionMenu,
    permissionThreadPolicy,
    permissionTurnPolicy,
    reasoningLabel,
    renderContextUsage,
    renderModelMenuMain,
    renderModels,
    renderPermissionMenu,
    selectedModel,
    selectedPermission,
    setPermissionMode,
    setPermissionProfiles,
    setPermissionVisibility,
    syncModelLabel,
    syncPermissionControl,
    syncPermissionSettings,
  };
}
