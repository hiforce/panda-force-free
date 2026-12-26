import { configureAttachmentUrls } from "../../shared/attachment-urls.js";
import type { WorkspaceConfiguration } from "../../shared/engine/types.js";
import { normalizeProjectPath } from "../../shared/project-visibility.js";
import { requestJson } from "../core/http-json.js";
import { storage, STORAGE_KEYS } from "../core/storage.js";
import { takeStartupRead } from "../startup/reads.js";
import type { FeatureOptions } from "./ports.js";

export function readWorkspaceConfiguration(cache?: RequestCache) {
  return requestJson<WorkspaceConfiguration>("/api/config", { cache, signal: AbortSignal.timeout(8000) });
}

type WorkspaceStartupOptions = FeatureOptions<
  "mutations" | "sessions" | "state" | "viewUpdates" | "workspacePreparation" | "$",
  "repositories" | "navigation" | "synchronization" | "workspace" | "composer" | "settings",
  "startup"
>;

export function createWorkspaceStartup({
  mutations,
  sessions,
  state,
  viewUpdates,
  workspacePreparation,
  $,
  repositoriesPort,
  navigationPort,
  synchronizationPort,
  workspacePort,
  composerPort,
  settingsPort,
}: WorkspaceStartupOptions) {
  async function prepareWorkspace(savedProject: string | null) {
    let configured = false;
    try {
      mutations.set("config", await takeStartupRead("config", readWorkspaceConfiguration));
      if (state.config.initialChoiceRequired === false) document.documentElement.dataset.databaseConfigured = "true";
      configureAttachmentUrls(state.config.attachmentUrlPrefix);
      if (
        repositoriesPort.cachedSidebar?.home &&
        repositoriesPort.cachedSidebar.home !== state.config.home &&
        !synchronizationPort.threadListHasFreshData
      ) {
        sessions.replaceThreads([]);
        repositoriesPort.sidebarCache.saveThreads([], state.config.home);
      }
      configured = true;
    } catch {
      workspacePreparation.fail("configuration");
    }
    let initialProject = savedProject;
    if (savedProject && savedProject !== "~" && state.config.home) {
      const path = normalizeProjectPath(savedProject, state.config.home),
        roots = state.config.browseRoots || [state.config.home];
      if (
        !path ||
        !roots.some((root) => {
          const normalized = normalizeProjectPath(root);
          return normalized && (path === normalized || path.startsWith(normalized === "/" ? "/" : normalized + "/"));
        })
      ) {
        // A deployment can change mounted roots. Keep cached history, but do not
        // restore a workspace or active conversation from the previous runtime.
        initialProject = null;
        storage.remove(STORAGE_KEYS.project);
        navigationPort.rememberActiveThread(null);
        navigationPort.invalidateNavigation();
      }
    }
    if (state.config.projectless || initialProject === "~") workspacePort.setProjectless(false);
    else workspacePort.setWorkspace(initialProject || state.config.defaultCwd || ".", false);
    // Restore local drafts after validating the project, without waiting for
    // model/session RPCs. Keep any text already entered during startup.
    if (configured && !state.active && !$("#prompt").value) composerPort.restoreComposerDraft();
    if (state.threads.length) viewUpdates.request("sidebar");
    viewUpdates.request("composerPlaceholder");
    const initialSettingsPage = settingsPort.settingsRoutePage();
    if (initialSettingsPage) settingsPort.showSettings(initialSettingsPage, { updateRoute: false });
    if (configured) workspacePreparation.complete("configuration");
  }
  async function retryConfiguration() {
    mutations.set("config", await readWorkspaceConfiguration("no-store"));
    viewUpdates.request("workbench");
  }
  return { prepareWorkspace, retryConfiguration };
}
