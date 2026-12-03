import { normalizeProjectPath } from "../../shared/project-visibility.js";
import { requireElement } from "../core/dom.js";
import { storage, STORAGE_KEYS } from "../core/storage.js";
import type { SidebarOptions, SidebarSession } from "./contracts.js";

export function createSidebarProjectContext({ state, catalog, t }: Pick<SidebarOptions, "state" | "catalog" | "t">) {
  const savedProject = storage.get(STORAGE_KEYS.project);
  function projectKey(thread: SidebarSession) {
    if (catalog) {
      const project = catalog.projectForSession(thread.id);
      return project ? "project:" + project.id : "__tasks__";
    }
    return thread.projectless || !thread.cwd
      ? "__tasks__"
      : normalizeProjectPath(thread.cwd, state.config.home) || String(thread.cwd);
  }
  function projectName(key: string) {
    if (key === "__pinned__") return t("sessions.pinned");
    if (key === "__tasks__") return catalog ? t("sessions.unassignedSessions") : t("common.sessions");
    if (catalog) return catalog.get(key.slice(8))?.name || key;
    if (key === state.config.home) return "Home";
    return key.split("/").filter(Boolean).at(-1) || key;
  }
  function currentProject() {
    if (catalog)
      return state.active
        ? projectKey(state.active)
        : state.newSessionProjectId
          ? "project:" + state.newSessionProjectId
          : "__tasks__";
    if (state.projectless || (!state.active && !state.workspaceContext && savedProject === "~")) return "__tasks__";
    return (
      normalizeProjectPath(
        state.active?.cwd || state.workspaceContext?.cwd || savedProject || requireElement("#projectPath").textContent,
        state.config.home,
      ) || ""
    );
  }
  return { projectKey, projectName, currentProject };
}

export function startSidebarProjectSession(
  project: string,
  { catalog, navigation, workspace, notices }: Pick<SidebarOptions, "catalog" | "navigation" | "workspace" | "notices">,
) {
  if (catalog) {
    navigation.startNewTask({ projectId: project.startsWith("project:") ? project.slice(8) : null });
    return;
  }
  if (project === "__tasks__") {
    if (workspace.useProjectless) workspace.useProjectless();
    else {
      workspace.setProjectless();
      navigation.startNewTask();
    }
  } else if (workspace.selectWorkbenchProject) {
    void workspace
      .selectWorkbenchProject(project)
      .catch((error: unknown) => notices.addPersistentError(error instanceof Error ? error.message : String(error)));
  } else {
    workspace.setWorkspace(project);
    navigation.startNewTask();
  }
}
