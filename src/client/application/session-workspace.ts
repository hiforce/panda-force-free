import { createSessionWorkspace } from "../session-workspace/controller.js";
import { createSessionSettingsDialog } from "../session-workspace/settings-dialog.js";
import { createComposerSettingsMenu } from "../session-workspace/composer-settings.js";
import { createSessionToolRegistry } from "../session-workspace/tool-registry.js";
import { createSessionToolStorage } from "../session-workspace/tool-storage.js";
import { parseWorkbenchRoute } from "../navigation/workbench-route.js";
import { findElement } from "../core/dom.js";

import type { SessionWorkspaceAccess, SessionWorkspaceOptions } from "../contracts/session-workspace.js";
import type { FeatureOptions } from "./ports.js";
import { createSessionWorkspaceProjection } from "./session-workspace-projection.js";

type SessionWorkspaceAssembly = FeatureOptions<
  "state" | "identity" | "t" | "i18n",
  "sidebarLayout" | "models" | "status" | "approvals" | "projects" | "panels" | "details" | "timing" | "notices",
  "sessionWorkspace"
> & { sessionAccess: SessionWorkspaceAccess };

/** The inspector consumes domain projections and invokes named capabilities, never engine RPCs. */
export function assembleSessionWorkspace(options: SessionWorkspaceAssembly) {
  const {
    state,
    identity,
    t,
    i18n,
    modelsPort,
    statusPort,
    approvalsPort,
    projectsPort,
    sessionAccess,
    panelsPort,
    detailsPort,
    timingPort,
    noticesPort,
    sidebarLayoutPort,
  } = options;
  const creation = sessionAccess.activeCreation;
  const isSessionPage = () => {
    if (creation()) return true;
    const route = parseWorkbenchRoute();
    return route.page === "task" && route.id === state.active?.id;
  };
  const settings = createSessionSettingsDialog({
    t,
    read: () => creation()?.controls() || modelsPort.sessionControlView(),
    applyModel: (id, model, effort) => {
      const domain = creation();
      if (domain) {
        if (domain.key !== id) throw new Error(t("sessionview.sessionChanged"));
        domain.applyModel(model, effort);
        panel.refresh();
      } else modelsPort.applyModelSelection(id, model, effort);
    },
    applyRuntimeModel: (id, selection, runtime) => {
      const domain = creation();
      if (!domain) return modelsPort.applyRuntimeModel(id, selection, runtime);
      if (domain.key !== id) throw new Error(t("sessionview.sessionChanged"));
      domain.applyRuntimeSelection(selection, runtime);
      panel.refresh();
    },
    applyPermission: (...args) => modelsPort.applyPermissionSelection(...args),
    reloadModels: () => modelsPort.loadModels(),
    onError: (message) => noticesPort.addPersistentError(message),
  });
  modelsPort.setModelPicker(() => settings.open("model"));
  const composerSettings = createComposerSettingsMenu({
    t,
    read: () => creation()?.controls() || modelsPort.sessionControlView(),
    context: () => creation()?.key || state.active?.id || `new:${state.newSessionProjectId || "personal"}`,
    beforeOpen: () => {
      modelsPort.closeModelMenu();
      modelsPort.closePermissionMenu();
    },
    openDetail: (kind, navigation) => {
      if (
        kind === "model" ||
        creation() ||
        (isSessionPage() && state.active?.id) ||
        (kind === "permissions" && modelsPort.sessionControlView().permissionOwner === "harness")
      )
        settings.open(kind, navigation);
      else modelsPort.openPermissionMenu(navigation.back);
    },
  });
  i18n.subscribe(() => composerSettings.sync());
  const registry = createSessionToolRegistry([
    {
      id: "files",
      title: "common.files",
      description: "sessionview.filesHint",
      icon: "folderOpen",
      enabled: true,
      activate: () => panelsPort.openFilesDialog(),
    },
    {
      id: "changes",
      title: "sessionview.changes",
      description: "sessionview.changesHint",
      icon: "gitBranch",
      enabled: true,
      activate: () => panelsPort.openReviewPanel(),
    },
    {
      id: "terminal",
      title: "common.terminal",
      description: "sessionview.terminalHint",
      icon: "terminal",
      enabled: true,
      activate: () => panelsPort.openUtilityPanel("terminal"),
    },
    {
      id: "notes",
      title: "sessionview.notes",
      description: "sessionview.notesHint",
      icon: "file",
      enabled: true,
      activate: () => {},
    },
    {
      id: "checklist",
      title: "sessionview.checklist",
      description: "sessionview.checklistHint",
      icon: "list",
      enabled: false,
      activate: () => {},
    },
    {
      id: "browser",
      title: "common.browser",
      description: "sessionview.browserHint",
      icon: "globe",
      enabled: true,
      activate: () => panelsPort.openUtilityPanel("browser"),
    },
    {
      id: "side-tasks",
      title: "common.sideTasks",
      description: "sessionview.sideTasksHint",
      icon: "messageSquare",
      enabled: true,
      activate: () => panelsPort.openUtilityPanel("side-task"),
    },
  ]);
  const store = createSessionToolStorage(registry, identity);
  const { read, pendingQuestion } = createSessionWorkspaceProjection({
    creation,
    state,
    t,
    modelsPort,
    statusPort,
    approvalsPort,
    projectsPort,
    timingPort,
  });
  const panel = createSessionWorkspace({
    t,
    i18n,
    read,
    renderSections: (host) => creation()?.renderSections(host),
    isSessionPage,
    registry,
    store,
    associateProject: () => {
      if (state.active?.id)
        void sessionAccess.associateProject(state.active.id).catch((error) => noticesPort.addPersistentError(error));
    },
    openSettings: (kind) => {
      modelsPort.closeModelMenu();
      modelsPort.closePermissionMenu();
      settings.open(kind);
    },
    openSessionActions: () => detailsPort.syncSummaryPanel(),
    beforeOpen: () => {
      panelsPort.closeFilesDialog();
      panelsPort.setSidePanelOpen(false, false);
      panelsPort.setSummaryPanelOpen(false);
    },
    pendingAction: () => {
      if (creation()) {
        const card = document.querySelector(".creation-session-status .user-input-card");
        if (card) {
          card.scrollIntoView({ block: "center" });
          findElement("button:not(:disabled), input:not(:disabled), textarea:not(:disabled)", card)?.focus({
            preventScroll: true,
          });
        }
        return;
      }
      const card = approvalsPort.pendingCard(state.active?.id || "") || pendingQuestion();
      if (!card) return;
      if (card instanceof HTMLDetailsElement) card.open = true;
      card.scrollIntoView({ block: "center", behavior: "smooth" });
      findElement("button:not(:disabled), input:not(:disabled)", card)?.focus({ preventScroll: true });
    },
    toast: (message) => noticesPort.toast(message),
    search: () => {
      if (sidebarLayoutPort.mobileSidebarEnabled()) sidebarLayoutPort.setSidebarOpen(false);
      sessionAccess.openSearch();
    },
    layoutChanged: () => sidebarLayoutPort.syncSidebarLayout(),
  });
  return {
    bind: panel.bind,
    open: panel.open,
    isOpen: panel.isOpen,
    setOpen: panel.setOpen,
    close: panel.close,
    openUsage: panel.openUsage,
    openSettings: (kind: Parameters<SessionWorkspaceOptions["openSettings"]>[0]) => settings.open(kind),
    refresh() {
      settings.sync();
      if (!isSessionPage() && parseWorkbenchRoute().page !== "new") settings.close();
      panel.refresh();
      composerSettings.sync();
    },
  };
}
