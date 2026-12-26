import type { DiagnosticsPort } from "../contracts/shell-ports.js";
import { filterAppModels } from "../runtime-models/catalog.js";
import type { FeatureOptions } from "./ports.js";

type DiagnosticsOptions = FeatureOptions<
  "viewUpdates" | "stateDomains" | "state",
  | "status"
  | "workbench"
  | "repositories"
  | "notifications"
  | "approvals"
  | "panels"
  | "synchronization"
  | "review"
  | "account"
  | "workspace"
  | "images"
  | "navigation"
  | "startup"
  | "sidebarLayout"
  | "settings"
  | "models"
  | "viewport",
  "diagnostics"
>;

function browserTestControls(options: DiagnosticsOptions) {
  const testScope = options.stateDomains.scope("diagnostics", { testing: true });
  return {
    sessionRuntime: options.statusPort.sessionRuntime,
    workbench: options.workbenchPort.workbench,
    persistentConversationCache: options.repositoriesPort.persistentConversationCache,
    notify: options.notificationsPort.onNotification.bind(options.notificationsPort),
    request: options.approvalsPort.onServerRequest.bind(options.approvalsPort),
    state: testScope.state,
    mutations: testScope.mutations,
    browserState: options.panelsPort.browserState,
    renderThreads: () => options.viewUpdates.request("sidebar"),
    applyThreadSummaries: options.synchronizationPort.applyThreadSummaries.bind(options.synchronizationPort),
    refreshThreadRowMetadata: options.statusPort.refreshThreadRowMetadata.bind(options.statusPort),
    navigateBrowser: options.panelsPort.navigateBrowser.bind(options.panelsPort),
    renderChanges: () => options.viewUpdates.request("review"),
    renderAccount: options.accountPort.renderAccount.bind(options.accountPort),
    renderHeader: () => options.viewUpdates.request("header"),
    refreshComposerPlaceholder: options.workspacePort.refreshComposerPlaceholder.bind(options.workspacePort),
    setProjectless: options.workspacePort.setProjectless.bind(options.workspacePort),
    openImageViewer: options.imagesPort.openImageViewer.bind(options.imagesPort),
    openThread: options.navigationPort.openThread.bind(options.navigationPort),
    loadInitial: options.startupPort.loadInitial.bind(options.startupPort),
    startNewTask: options.navigationPort.startNewTask.bind(options.navigationPort),
    setSidebarOpen: options.sidebarLayoutPort.setSidebarOpen.bind(options.sidebarLayoutPort),
    openSettings: options.settingsPort.openSettings.bind(options.settingsPort),
    closeSettings: options.settingsPort.closeSettings.bind(options.settingsPort),
    settingsRoutePage: options.settingsPort.settingsRoutePage.bind(options.settingsPort),
    selectedPermission: options.modelsPort.selectedPermission.bind(options.modelsPort),
    permissionThreadPolicy: options.modelsPort.permissionThreadPolicy.bind(options.modelsPort),
    permissionTurnPolicy: options.modelsPort.permissionTurnPolicy.bind(options.modelsPort),
    setPermissionMode: options.modelsPort.setPermissionMode.bind(options.modelsPort),
    setPermissionProfiles: options.modelsPort.setPermissionProfiles.bind(options.modelsPort),
    setPermissionVisibility: options.modelsPort.setPermissionVisibility.bind(options.modelsPort),
    renderPermissionMenu: options.modelsPort.renderPermissionMenu.bind(options.modelsPort),
    renderModels: options.modelsPort.renderModels.bind(options.modelsPort),
    loadModels: options.modelsPort.loadModels.bind(options.modelsPort),
    syncTurnSnapshot: options.synchronizationPort.syncTurnSnapshot.bind(options.synchronizationPort),
    recordTurnReview: options.reviewPort.recordTurnReview.bind(options.reviewPort),
    scrollOpenedThreadToBottom: options.viewportPort.scrollOpenedThreadToBottom.bind(options.viewportPort),
    filterAppModels,
  };
}

// The public snapshot and the test harness have different state access.
export function assembleDiagnostics(options: DiagnosticsOptions): DiagnosticsPort {
  const browser = globalThis as typeof globalThis & { __pandaForceDebug?: object };
  return {
    bind() {
      if (browser.__pandaForceTest === true) {
        browser.__pandaForceDebug = browserTestControls(options);
        return;
      }
      const { state } = options;
      browser.__pandaForceDebug = Object.freeze({
        snapshot: () =>
          Object.freeze({
            connected: state.connected,
            activeThreadId: state.active?.id || null,
            threadCount: state.threads.length,
          }),
      });
    },
  };
}
