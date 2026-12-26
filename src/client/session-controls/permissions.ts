import type { PermissionProfile } from "../../shared/engine/types.js";
import type { Translate } from "../../shared/i18n/messages.js";
import type { NoticesPort } from "../contracts/shell-ports.js";
import type { StateReader, StateWriter } from "../contracts/ownership.js";
import { localizeAttribute, localizeText, setMessageHtml, setOpaqueText } from "../i18n/index.js";
import { codexIcon } from "../core/codex-icons.js";
import { requireElement as $ } from "../core/dom.js";
import { storage, STORAGE_KEYS } from "../core/storage.js";
import { createLatestRequestGate } from "../core/request-generation.js";
import { focusMenuSelection, bindMenuDismiss, mountSessionMenu, restoreSessionMenu } from "../ui/composer-menu.js";
import { bindPermissionConfirmation } from "./permission-confirmation.js";
import {
  chooseSessionPermission,
  listedSessionPermissions,
  normalizePermissionProfiles,
  normalizeSessionPermission,
  sessionPermissionDescription,
  sessionPermissionLabel,
  threadPermissionPolicy,
  turnPermissionPolicy,
  type SessionPermission,
} from "./permission-policy.js";

interface PermissionControlsOptions {
  t: Translate;
  state: StateReader<"models">;
  listProfiles(cwd: string | null): Promise<readonly PermissionProfile[]>;
  toast: NoticesPort["toast"];
  mutations: StateWriter<"models">;
  onSettingsChanged(): void;
  closeModelMenu(): void;
  syncTaskNotifySettings(): void;
}

function renderPermissionText(target: HTMLElement, choice: SessionPermission, t: Translate) {
  if (choice.kind === "legacy") localizeText(target, choice.label, undefined, t);
  else setOpaqueText(target, choice.label);
}

function renderPermissionOption(
  choice: SessionPermission,
  checked: boolean,
  t: Translate,
  select: (mode: string) => void,
) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "permission-option";
  button.dataset.permissionMode = choice.mode;
  button.role = "menuitemradio";
  button.disabled = !choice.allowed;
  button.setAttribute("aria-checked", String(checked));
  setMessageHtml(
    button,
    `<span class="permission-option-icon">${codexIcon(choice.icon)}</span><span class="permission-option-copy"><strong></strong><small></small></span><span class="permission-option-check">${checked ? codexIcon("check") : ""}</span>`,
  );
  renderPermissionText($("strong", button), choice, t);
  const description = $("small", button);
  if (!choice.allowed) localizeText(description, "common.notAllowedByManagedSettings", undefined, t);
  else if (choice.kind === "legacy") localizeText(description, choice.description, undefined, t);
  else if (choice.description) setOpaqueText(description, choice.description);
  else localizeText(description, "common.customPermissionProfile", undefined, t);
  button.onclick = () => select(choice.mode);
  return button;
}

/** Session permission selection owns menu state and delegates policy and confirmation. */
export function createSessionPermissionControls({
  t,
  state,
  listProfiles,
  toast,
  mutations,
  onSettingsChanged,
  closeModelMenu,
  syncTaskNotifySettings,
}: PermissionControlsOptions) {
  const permissionProfileRequestGate = createLatestRequestGate();
  const confirm = bindPermissionConfirmation($("#fullAccessDialog"), $("#confirmFullAccess"), syncPermissionSettings);
  let permissionMenuBack: (() => void) | null = null;
  let permissionMenuTrigger = $("#modeButton");
  const autoReviewSupported = () => state.account?.type === "chatgpt";
  const capabilities = () => ({
    autoReview: autoReviewSupported(),
    fullAccess: state.permissionVisibility.fullAccess,
    profiles: state.permissionProfiles,
  });
  const currentChoice = (mode = state.permissionMode) => chooseSessionPermission(mode, capabilities());
  const currentDestination = () => state.active?.id ?? `new:${state.newSessionProjectId ?? "personal"}`;

  function permissionProfileCwd() {
    if (state.projectless) return null;
    const path =
      state.active?.cwd ||
      state.workspaceContext?.cwd ||
      storage.get(STORAGE_KEYS.project) ||
      state.config.defaultCwd ||
      null;
    return typeof path === "string" && path.startsWith("~") ? state.config.home + path.slice(1) : path;
  }
  function selectedPermission() {
    const selected = normalizeSessionPermission(currentChoice());
    if (selected.mode !== state.permissionMode) {
      mutations.set("permissionMode", selected.mode);
      storage.set(STORAGE_KEYS.permissionMode, selected.mode);
    }
    return selected;
  }
  function setPermissionProfiles(profiles: readonly PermissionProfile[] = []) {
    mutations.set("permissionProfiles", normalizePermissionProfiles(profiles));
    syncPermissionControl();
  }
  let loading: { cwd: string | null; work: Promise<boolean> } | undefined;
  function loadPermissionProfiles() {
    if (!state.connected) return Promise.resolve(false);
    const cwd = permissionProfileCwd();
    if (loading && loading.cwd === cwd) return loading.work;
    const work = loadProfiles().finally(() => {
      if (loading?.work === work) loading = undefined;
    });
    loading = { cwd, work };
    return work;
  }
  async function loadProfiles() {
    if (!state.connected) return false;
    const requestId = permissionProfileRequestGate.next();
    const cwd = permissionProfileCwd();
    const current = () =>
      state.connected && permissionProfileRequestGate.isCurrent(requestId) && cwd === permissionProfileCwd();
    try {
      const profiles = await listProfiles(cwd);
      if (!current()) return false;
      setPermissionProfiles(profiles);
      return true;
    } catch {
      if (current()) setPermissionProfiles([]);
      return false;
    }
  }
  function renderPermissionMenu() {
    const list = $("#permissionOptions");
    list.replaceChildren(
      ...listedSessionPermissions(capabilities()).map((choice) =>
        renderPermissionOption(choice, choice.mode === state.permissionMode, t, choosePermissionMode),
      ),
    );
  }
  function syncPermissionSettings(selected = selectedPermission()) {
    renderPermissionText($("#settingsPermissionValue"), selected, t);
    $("#settingsAutoReviewRow").hidden = true;
    $("#settingsAutoReviewToggle").checked = autoReviewSupported();
    $("#settingsFullAccessToggle").checked = state.permissionVisibility.fullAccess;
    syncTaskNotifySettings();
  }
  function syncPermissionControl() {
    const selected = selectedPermission();
    const modeButton = $("#modeButton");
    const label = $("#modeButton .control-label");
    if (state.planMode) localizeText(label, "common.planMode", undefined, t);
    else renderPermissionText(label, selected, t);
    const mode = state.planMode ? t("common.planMode") : sessionPermissionLabel(selected, t);
    for (const attribute of ["aria-label", "title"])
      localizeAttribute(modeButton, attribute, "common.permissionSetting", { mode }, t);
    modeButton.dataset.permissionMode = state.planMode ? "plan" : state.permissionMode;
    modeButton.classList.toggle("active", state.planMode || state.permissionMode !== "default");
    syncPermissionSettings(selected);
    renderPermissionMenu();
    onSettingsChanged();
  }
  function setPermissionMode(mode: string) {
    const selected = currentChoice(mode);
    if (!selected?.allowed) return;
    mutations.set("permissionMode", mode);
    storage.set(STORAGE_KEYS.permissionMode, mode);
    syncPermissionControl();
    closePermissionMenu();
    toast(sessionPermissionLabel(selected, t));
  }
  function setPermissionVisibility(kind: string, enabled: boolean) {
    if (kind !== "autoReview" && kind !== "fullAccess") return;
    mutations.edit("permissionVisibility", (draft) => {
      draft[kind] = Boolean(enabled);
    });
    storage.set(
      kind === "autoReview" ? "panda-force-permission-auto-review" : STORAGE_KEYS.permissionFullAccess,
      String(Boolean(enabled)),
    );
    syncPermissionControl();
  }
  function openPermissionMenu(back: (() => void) | null = null) {
    closeModelMenu();
    permissionMenuBack = back;
    permissionMenuTrigger = $("#modeButton").getClientRects().length ? $("#modeButton") : $("#composerSettingsButton");
    $("#permissionMenuBack").hidden = !back;
    syncPermissionControl();
    $("#permissionMenu").hidden = false;
    mountSessionMenu($("#permissionMenu"), permissionMenuTrigger, closePermissionMenu);
    permissionMenuTrigger.setAttribute("aria-expanded", "true");
    focusMenuSelection($("#permissionMenu"));
  }
  function closePermissionMenu() {
    const menu = $("#permissionMenu");
    menu.hidden = true;
    restoreSessionMenu(menu);
    $("#modeButton").setAttribute("aria-expanded", "false");
    permissionMenuTrigger.setAttribute("aria-expanded", "false");
  }
  function choosePermissionMode(mode: string) {
    closePermissionMenu();
    if (mode !== "full-access" || state.permissionMode === mode) {
      setPermissionMode(mode);
      return;
    }
    if (!currentChoice(mode)?.allowed) return;
    const destination = currentDestination();
    confirm(() => {
      if (currentDestination() !== destination) toast(t("sessionview.sessionChanged"));
      else if (!currentChoice(mode)?.allowed) toast(t("sessionview.permissionUnavailable"));
      else setPermissionMode(mode);
    });
  }
  function applyPermissionSelection(sessionId: string, mode: string) {
    if (!sessionId || state.active?.id !== sessionId) throw new Error(t("sessionview.sessionChanged"));
    if (!currentChoice(mode)?.allowed) throw new Error(t("sessionview.permissionUnavailable"));
    choosePermissionMode(mode);
  }
  function confirmFullAccessSelection(isAvailable: () => boolean, callback: () => void) {
    if (!isAvailable()) throw new Error(t("sessionview.permissionUnavailable"));
    confirm(() => {
      if (!isAvailable()) toast(t("sessionview.permissionUnavailable"));
      else callback();
    });
  }
  $("#settingsAutoReviewToggle").onchange = () =>
    setPermissionVisibility("autoReview", $("#settingsAutoReviewToggle").checked);
  $("#settingsFullAccessToggle").onchange = () => {
    const toggle = $("#settingsFullAccessToggle");
    if (!toggle.checked) setPermissionVisibility("fullAccess", false);
    else {
      toggle.checked = false;
      confirm(() => setPermissionVisibility("fullAccess", true));
    }
  };
  $("#permissionMenuBack").onclick = () => {
    closePermissionMenu();
    permissionMenuBack?.();
  };
  bindMenuDismiss($("#permissionMenu"), () => permissionMenuTrigger, closePermissionMenu);
  $("#modeButton").onclick = () => {
    if ($("#permissionMenu").hidden) openPermissionMenu();
    else closePermissionMenu();
  };
  return {
    closePermissionMenu,
    openPermissionMenu,
    loadPermissionProfiles,
    renderPermissionMenu,
    selectedPermission,
    permissionThreadPolicy: () => threadPermissionPolicy(selectedPermission()),
    permissionTurnPolicy: (cwd: string) => turnPermissionPolicy(selectedPermission(), cwd),
    setPermissionMode,
    setPermissionProfiles,
    setPermissionVisibility,
    syncPermissionControl,
    syncPermissionSettings,
    applyPermissionSelection,
    confirmFullAccessSelection,
    permissionsView: () =>
      listedSessionPermissions(capabilities()).map((choice) => ({
        id: choice.mode,
        label: sessionPermissionLabel(choice, t),
        description: sessionPermissionDescription(choice, t),
        allowed: choice.allowed,
      })),
  };
}
