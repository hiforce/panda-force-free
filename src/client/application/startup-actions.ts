import { needsSessions, routeEvent } from "../core/route-demand.js";
import { errorMessage } from "../../shared/errors.js";
import type { createLifecycle } from "../core/lifecycle.js";
import { storage, STORAGE_KEYS } from "../core/storage.js";
import { trackMobileViewport } from "../workbench-chrome/mobile-viewport.js";
import { confirmAction } from "../ui/confirmation-dialog.js";
import type { FeatureOptions } from "./ports.js";

type WorkspaceBootOptions = FeatureOptions<
  "workspacePreparation" | "configurationReadiness" | "viewUpdates",
  "sidebarLayout" | "models" | "repositories" | "projects" | "sidebar" | "navigation" | "transport",
  "startup"
> & {
  prepareWorkspace(project: string | null): Promise<void>;
};

export function createWorkspaceBoot({
  workspacePreparation,
  configurationReadiness,
  viewUpdates,
  sidebarLayoutPort,
  modelsPort,
  repositoriesPort,
  projectsPort,
  sidebarPort,
  navigationPort,
  transportPort,
  prepareWorkspace,
}: WorkspaceBootOptions) {
  return async (lifecycle: ReturnType<typeof createLifecycle>) => {
    workspacePreparation.start("connection");
    workspacePreparation.start("configuration");
    trackMobileViewport();
    const savedProject = storage.get(STORAGE_KEYS.project);
    sidebarLayoutPort.syncSidebarLayout();
    modelsPort.syncPermissionControl();
    if (repositoriesPort.cachedSidebar) viewUpdates.request("sidebar");
    configurationReadiness.start(prepareWorkspace(savedProject));
    if (globalThis.__pandaForceIdentity?.role === "member") {
      await configurationReadiness.ready;
      await projectsPort.businessProjects.load();
      workspacePreparation.complete("connection");
      workspacePreparation.complete("sessions");
      workspacePreparation.complete("models");
      workspacePreparation.complete("permissions");
      workspacePreparation.complete("projects");
      viewUpdates.request("workbench");
      return;
    }
    let connected = false;
    function activate() {
      if (connected || !needsSessions()) return;
      connected = true;
      void sidebarPort.loadProjectVisibility().catch(() => {});
      // Let the first sidebar and history render before pruning IndexedDB.
      lifecycle.timeout(() => repositoriesPort.pruneConversationCaches(), 3000);
      lifecycle.interval(() => repositoriesPort.pruneConversationCaches(), 60_000);
      void navigationPort.restoreCachedStartup(storage.get(STORAGE_KEYS.activeThread), () => true);
      transportPort.connect();
      modelsPort.loadModels();
    }
    lifecycle.on(window, routeEvent, activate);
    activate();
    if (!connected) {
      workspacePreparation.complete("connection");
      workspacePreparation.complete("sessions");
      workspacePreparation.complete("models");
      workspacePreparation.complete("permissions");
      workspacePreparation.complete("projects");
    }
    await configurationReadiness.ready;
  };
}

type StartupRetryOptions = FeatureOptions<
  "state" | "workspacePreparation",
  "transport" | "synchronization" | "sidebar" | "projects" | "models",
  "startup"
> & {
  retryConfiguration(): Promise<void>;
};

export function bindStartupRetries({
  state,
  workspacePreparation,
  transportPort,
  synchronizationPort,
  sidebarPort,
  projectsPort,
  modelsPort,
  retryConfiguration,
}: StartupRetryOptions) {
  workspacePreparation.registerRetry("configuration", retryConfiguration);
  workspacePreparation.registerRetry("connection", () => {
    transportPort.connect();
    return state.connected;
  });
  workspacePreparation.registerRetry("sessions", async () => {
    const result = await transportPort.rpc("thread/list", {
      limit: 50,
      sortKey: "recency_at",
      sortDirection: "desc",
    });
    synchronizationPort.applyThreadSummaries(result.data || []);
    return result;
  });
  workspacePreparation.registerRetry("projects", () =>
    Promise.all([sidebarPort.loadProjectVisibilityRaw(), projectsPort.businessProjects.load()]),
  );
  workspacePreparation.registerRetry("models", () => modelsPort.loadModelsRaw());
  workspacePreparation.registerRetry("permissions", () => modelsPort.loadPermissionProfilesRaw());
}

type StartupAccountOptions = FeatureOptions<"$", "transport" | "account" | "notices", "startup"> & {
  clearSessionCaches(): Promise<void>;
};

export function bindModelLogout({
  $,
  transportPort,
  accountPort,
  noticesPort,
  clearSessionCaches,
}: StartupAccountOptions) {
  $("#accountLogout").onclick = async () => {
    if (
      !(await confirmAction({
        title: "workbench.logOutOfModelAccount",
        message: "workbench.logOutOfTheModelAccountUsedByThisWorkspace",
        confirmText: "common.logOut",
        cancelText: "common.cancel",
        returnFocus: $("#accountLogout"),
      }))
    )
      return;
    try {
      await transportPort.rpc("account/logout");
      await clearSessionCaches();
      await accountPort.loadAccount(true);
    } catch (error) {
      noticesPort.addPersistentError(errorMessage(error));
    }
  };
}
