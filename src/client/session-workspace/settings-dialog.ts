import { createRuntimeModelField } from "../runtime-models/model-field.js";
import { syncComposerPanelViewport } from "../ui/composer-panel-viewport.js";
import { closestElement, requireElement } from "../core/dom.js";
import { setMessageHtml } from "../i18n/index.js";
import type { RuntimeSelection } from "../../shared/engine/runtime-selection.js";
import type { SessionControlView, SessionSettingsDialogOptions } from "../contracts/session-workspace.js";
import type { ComposerSettingsNavigation } from "./composer-settings.js";
import { mountSessionEfforts, refreshSettingsFields, sessionSettingsMarkup } from "./model-fields.js";
import { createRuntimeSettingsSubmission } from "./runtime-settings-submission.js";
import { ModalDialog } from "../ui/modal-dialog.js";

function initialRuntimeSelection(
  draft: RuntimeSelection | null,
  snapshot: SessionControlView,
  model: string,
  effort: string,
) {
  return draft || snapshot.requestedSelection || { runtimeId: snapshot.runtimeId, model, effort };
}

/** An edit buffer lives only for the open dialog; Cancel never writes engine settings. */
export function createSessionSettingsDialog({
  t,
  read,
  applyModel,
  applyPermission,
  reloadModels,
  onError,
  applyRuntimeModel,
}: SessionSettingsDialogOptions) {
  const modal = new ModalDialog("session-dialog session-settings-dialog composer-panel", {
    id: "sessionSettingsDialog",
  });
  const dialog = modal.element;
  dialog.setAttribute("aria-labelledby", "sessionSettingsDialogTitle");
  let sessionId = "",
    kind: "model" | "permissions" = "model",
    model = "",
    effort = "",
    permission = "";
  let returnFocus: HTMLElement | null = null;
  let navigation: ComposerSettingsNavigation | null = null;
  let opening = 0;
  let draftFlow = -1;
  let catalogSignature = "";
  const runtimeSubmission = createRuntimeSettingsSubmission({
    dialog,
    t,
    readSessionId: () => read().sessionId,
    apply: applyRuntimeModel,
    close,
  });
  let runtimeDraft: RuntimeSelection | null = null;
  let runtimeField: ReturnType<typeof createRuntimeModelField> | null = null;
  function renderEfforts() {
    const selected = read().models.find((item) => item.id === model);
    effort = mountSessionEfforts(requireElement("#sessionSettingEfforts", dialog), selected, effort, t, (value) => {
      effort = value;
    });
  }
  function render() {
    const snapshot = read();
    if (!snapshot.models.some((item) => item.id === model)) {
      model = snapshot.models.find((item) => item.id === snapshot.model)?.id || snapshot.models[0]?.id || "";
      effort = snapshot.effort;
    }
    catalogSignature = JSON.stringify(kind === "model" ? snapshot.models : snapshot.permissions);
    const canSave =
      kind === "model"
        ? snapshot.models.length > 0
        : snapshot.permissions.some((item) => item.id === permission && item.allowed);
    const applicationSelection =
      kind === "model" && (!!snapshot.runtimeId || snapshot.permissionOwner === "creation") && !!applyRuntimeModel;
    runtimeField?.close();
    runtimeField = applicationSelection
      ? createRuntimeModelField(
          t,
          "session-runtime",
          () => {
            if (dialog.open && runtimeField)
              requireElement('#sessionSettingsForm button[type="submit"]').disabled = !runtimeField.ready();
          },
          snapshot.permissionOwner === "creation" ? "creation" : true,
        )
      : null;
    setMessageHtml(
      dialog,
      sessionSettingsMarkup(
        snapshot,
        {
          kind,
          model,
          effort,
          permission,
          navigation: Boolean(navigation),
          runtime: runtimeField?.html() ?? null,
          canSave,
        },
        t,
      ),
    );
    if (runtimeField) {
      requireElement('#sessionSettingsForm button[type="submit"]').disabled = true;
      void runtimeField.mount(dialog, initialRuntimeSelection(runtimeDraft, snapshot, model, effort));
    } else if (kind === "model") renderEfforts();
  }
  function close() {
    if (!dialog.open) return;
    runtimeSubmission.reset();
    modal.close();
  }
  function open(nextKind: "model" | "permissions", nextNavigation: ComposerSettingsNavigation | null = null) {
    const snapshot = read();
    if (!snapshot.sessionId || (nextKind === "permissions" && snapshot.hidePermissionSetting)) return;
    opening++;
    runtimeSubmission.reset();
    returnFocus =
      nextNavigation?.trigger || (document.activeElement instanceof HTMLElement ? document.activeElement : null);
    const preserve = nextNavigation && nextNavigation.flow === draftFlow && sessionId === snapshot.sessionId;
    navigation = nextNavigation;
    draftFlow = nextNavigation?.flow ?? -1;
    dialog.classList.toggle("composer-settings-detail", Boolean(navigation));
    sessionId = snapshot.sessionId;
    kind = nextKind;
    if (!preserve) {
      runtimeDraft = null;
      model = snapshot.model;
      effort = snapshot.effort;
      permission = snapshot.permission;
    }
    render();
    if (!dialog.open) modal.show({ returnFocus: () => (returnFocus?.getClientRects().length ? returnFocus : null) });
    syncComposerPanelViewport(dialog);
    returnFocus?.setAttribute("aria-expanded", "true");
    requireElement("#sessionSettingsDialogTitle").focus({ preventScroll: true });
  }
  function sync() {
    if (!dialog.open) return;
    const snapshot = read();
    if (snapshot.sessionId !== sessionId) close();
    else if (
      !runtimeField &&
      JSON.stringify(kind === "model" ? snapshot.models : snapshot.permissions) !== catalogSignature
    )
      refreshSettingsFields(dialog, render);
  }
  modal.dismissBackdrop(close, { bubble: true });
  dialog.addEventListener("click", async (event) => {
    if (closestElement("[data-settings-back]", event.target)) {
      const back = navigation?.back;
      close();
      requestAnimationFrame(() => back?.());
      return;
    }
    const selectedModel = closestElement("[data-settings-model]", event.target)?.dataset.settingsModel;
    if (selectedModel && read().models.some((item) => item.id === selectedModel)) {
      model = selectedModel;
      render();
      const choice = dialog.querySelector(`[data-settings-model="${CSS.escape(model)}"]`);
      if (choice instanceof HTMLElement) choice.focus({ preventScroll: true });
    }
    if (closestElement("[data-settings-dismiss]", event.target)) close();
    if (closestElement("#sessionReloadModels", event.target)) {
      const button = requireElement("button#sessionReloadModels", dialog);
      button.disabled = true;
      const requested = opening;
      const current = () => dialog.open && requested === opening && read().sessionId === sessionId;
      try {
        await reloadModels();
      } catch (error) {
        if (current()) onError(error instanceof Error ? error.message : String(error));
      }
      if (current()) render();
    }
  });
  dialog.addEventListener("change", (event) => {
    const target = event.target;
    if (target instanceof HTMLSelectElement && target.id === "sessionSettingModel") {
      model = target.value;
      renderEfforts();
    }
    if (target instanceof HTMLInputElement && target.name === "session-permission") {
      permission = target.value;
      requireElement('#sessionSettingsForm button[type="submit"]').disabled = !read().permissions.some(
        (item) => item.id === permission && item.allowed,
      );
    }
  });
  dialog.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (read().sessionId !== sessionId) {
      close();
      onError(t("sessionview.sessionChanged"));
      return;
    }
    if (runtimeField) return runtimeSubmission.submit(runtimeField, sessionId);
    // Close before the existing full-access confirmation is allowed to open.
    close();
    try {
      if (kind === "model") applyModel(sessionId, model, effort);
      else applyPermission(sessionId, permission);
    } catch (error) {
      onError(error instanceof Error ? error.message : String(error));
    }
  });
  dialog.addEventListener("close", () => {
    if (dialog.open) return;
    runtimeSubmission.reset();
    if (runtimeField) runtimeDraft = runtimeField.read();
    runtimeField?.close();
    runtimeField = null;
    returnFocus?.setAttribute("aria-expanded", "false");
    modal.restoreFocus();
  });
  const viewport = () => {
    if (dialog.open) syncComposerPanelViewport(dialog);
  };
  window.addEventListener("resize", viewport);
  window.visualViewport?.addEventListener("resize", viewport);
  window.visualViewport?.addEventListener("scroll", viewport);
  return { open, close, sync };
}
