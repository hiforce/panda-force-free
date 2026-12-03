// @ts-check

import { createProjectCatalog } from "../projects/catalog.js";
import { takeStartupRead } from "../startup/reads.js";
import { createThreadSidebar } from "../sidebar/controller.js";
import { readProjectVisibility, writeProjectVisibility } from "../projects/visibility-api.js";
/** @param {{rpc(method: "thread/delete", params: {threadId: string}): Promise<unknown>}} transport
 * @param {Pick<import("../contracts/features.js").DeliveryPort, "discardTurnStart">} delivery
 */
export function createSessionDeletion(transport, delivery) {
  /** @param {string} id */
  return async (id) => {
    const result = await transport.rpc("thread/delete", { threadId: id });
    delivery.discardTurnStart(id);
    return result;
  };
}

/** @param {import("./ports.js").FeatureOptions<"viewUpdates" | "state", never, "projects">} options */
export function assembleProjects({ viewUpdates, state }) {
  const businessProjects = createProjectCatalog({
    onChange: () =>
      queueMicrotask(() => {
        viewUpdates.request("sidebar");
        viewUpdates.request("workbench");
        viewUpdates.request("header");
        viewUpdates.request("workspaceContext");
      }),
    state,
  });
  return {
    businessProjects,
  };
}
/** @param {import("./ports.js").FeatureOptions<"viewUpdates" | "mutations" | "state" | "mutations" | "sessions" | "$" | "t" | "escapeHtml" | "shortPath" | "titleOf" | "workspacePreparation", "projects" | "repositories" | "navigation" | "workspace" | "sidebarLayout" | "status" | "commands" | "notices" | "synchronization", "sidebar"> & {associateProject: import("../contracts/workbench.js").ProjectActions["associateSession"], deleteSession: (id: string) => Promise<unknown>}} options */
export function assembleSidebar({
  deleteSession,
  viewUpdates,
  mutations,
  sessions,
  $,
  t,
  escapeHtml,
  shortPath,
  titleOf,
  workspacePreparation,
  projectsPort,
  repositoriesPort,
  navigationPort,
  associateProject,
  workspacePort,
  sidebarLayoutPort,
  statusPort,
  commandsPort,
  noticesPort,
  synchronizationPort,
  state,
}) {
  const sidebar = createThreadSidebar({
    sessions,
    t,
    state,
    catalog: projectsPort.businessProjects,
    onRender: () => viewUpdates.request("workbench"),
    display: {
      escapeHtml: (value) => escapeHtml(value),
      shortPath: (path) => shortPath(path),
      titleOf: (thread) => titleOf(thread),
      updateThreadRowMeta: (row, thread, meta) => statusPort.updateThreadRowMeta(row, thread, meta),
    },
    navigation: {
      openThread: (id) => navigationPort.openThread(id),
      startNewTask: (options) => navigationPort.startNewTask(options),
      associateProject,
    },
    workspace: {
      setWorkspace: (path) => workspacePort.setWorkspace(path),
      setProjectless: () => workspacePort.setProjectless(),
      selectWorkbenchProject: (path) => workspacePort.selectWorkbenchProject(path),
      useProjectless: () => workspacePort.useProjectless(),
    },
    layout: {
      mobileSidebarEnabled: () => sidebarLayoutPort.mobileSidebarEnabled(),
      setSidebarOpen: (open) => sidebarLayoutPort.setSidebarOpen(open),
    },
    notices: {
      toast: (...args) => noticesPort.toast(...args),
      getToastProject: () => noticesPort.getToastProject(),
      dismissToast: () => noticesPort.dismissToast(),
      addPersistentError: (...args) => noticesPort.addPersistentError(...args),
      removePersistentError: (key) => noticesPort.removePersistentError(key),
    },
    commands: {
      deleteSession,
      submitNativeSlashCommand: (thread, command) => commandsPort.submitNativeSlashCommand(thread, command),
      refreshThreadList: () => synchronizationPort.refreshThreadList(),
      cleanupDeletedSession: (id) => {
        repositoriesPort.evictConversationMemory(id);
        mutations.collection("goals").delete(id);
        statusPort.sessionRuntime.remove(id);
      },
      removeCachedConversation: (id) => {
        repositoriesPort.sidebarCache.remove(id);
        return repositoriesPort.conversations.remove(id);
      },
    },
    visibility: {
      initial: repositoriesPort.cachedSidebar?.visibility,
      saved: (snapshot) => repositoriesPort.sidebarCache.saveVisibility(snapshot),
      read: () => takeStartupRead("visibility", readProjectVisibility),
      write: writeProjectVisibility,
    },
  });

  const loadProjectVisibilityRaw = sidebar.loadProjectVisibility;
  function loadProjectVisibility() {
    return workspacePreparation.track(
      "projects",
      Promise.all([loadProjectVisibilityRaw(), projectsPort.businessProjects.load()]),
    );
  }
  return {
    bind() {
      $("#threadSearch").addEventListener("input", sidebar.renderThreads);
    },
    dispose: sidebar.dispose,
    renderThreads: sidebar.renderThreads,
    refreshSessionMenu: sidebar.refreshSessionMenu,
    openSessionMenu: sidebar.openSessionMenu,
    applyProjectVisibility: sidebar.applyProjectVisibility,
    setProjectHidden: sidebar.setProjectHidden,
    toggleProjectPinned: sidebar.toggleProjectPinned,
    isProjectPinned: sidebar.isProjectPinned,
    loadProjectVisibility,
    loadProjectVisibilityRaw,
  };
}
