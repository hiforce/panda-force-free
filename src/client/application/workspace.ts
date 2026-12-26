import { onRelease } from "../core/view-life.js";
import { needsSessions, whenSessions } from "../core/route-demand.js";
import {
  localizeAttribute,
  localizeText,
  messageHtml,
  setMessageHtml,
  setOpaqueAttribute,
  setOpaqueText,
} from "../i18n/index.js";
import { errorMessage, errorStatus } from "../../shared/errors.js";
import { findElements } from "../core/dom.js";
import { readWorkspaceContext, readWorkspaceFolders } from "../workspace/local-api.js";
import { httpErrorText } from "../i18n/errors.js";

import { codexIcon } from "../core/codex-icons.js";
import { storage, STORAGE_KEYS } from "../core/storage.js";
import { createLatestRequestGate } from "../core/request-generation.js";
import { ModalDialog } from "../ui/modal-dialog.js";
import { resolveComposerPlaceholder } from "../composer/placeholder.js";
import { parseWorkbenchRoute } from "../navigation/workbench-route.js";
import { creationSessionRoute } from "../navigation/creation-session-route.js";

import type { NavigationPort, WorkspacePort } from "../contracts/features.js";
import type { ActiveCreationSession } from "../contracts/session-workspace.js";
import type { FeatureOptions } from "./ports.js";

type WorkspaceOptions = FeatureOptions<
  "viewUpdates" | "mutations" | "$" | "escapeHtml" | "state" | "t" | "shortPath" | "titleOf",
  "timeline" | "models" | "composer" | "projects" | "goals" | "queue",
  "workspace"
> & {
  startNewTask: NavigationPort["startNewTask"];
  activeCreation: ActiveCreationSession;
};

function createWorkingFolderPicker(
  options: WorkspaceOptions,
  applyWorkingFolder: (path: string, canAdopt: () => boolean) => Promise<boolean>,
  setProjectless: WorkspacePort["setProjectless"],
) {
  const { $, t, state, escapeHtml, projectsPort, composerPort, startNewTask } = options;
  let folderBrowse: WorkspacePort["folderBrowse"] = { path: "~", parent: null, selected: null };
  const folderRequestGate = createLatestRequestGate();
  const confirmGate = createLatestRequestGate();
  const dialog = $("#folderDialog");
  const modal = new ModalDialog(dialog);
  const fileIcon = codexIcon("file");
  async function loadFolders(path = folderBrowse.path) {
    confirmGate.next();
    const generation = folderRequestGate.next();
    const list = $("#folderList"),
      input = $("#folderPathInput");
    // Seed navigation synchronously; a late response must not reset an editor's selection or caret.
    if (input.value !== path) input.value = path;
    $("#folderConfirm").disabled = true;
    setMessageHtml(list, `<div class="list-state">${messageHtml("common.loadingFolders", undefined, t)}</div>`);
    try {
      const data = await readWorkspaceFolders(path);
      if (!folderRequestGate.isCurrent(generation)) return;
      folderBrowse = { path: data.path, parent: data.parent, selected: data.path };
      if (input.ownerDocument.activeElement !== input) input.value = data.path;
      setOpaqueText($("#folderSelection"), data.path);
      $("#folderConfirm").disabled = false;
      $("#folderUp").disabled = !data.parent;
      setMessageHtml(list, "");
      for (const folder of data.folders) {
        const b = document.createElement("button");
        b.type = "button";
        b.className = "folder-item";
        setMessageHtml(b, `${fileIcon}<span>${escapeHtml(folder.name)}</span>`);
        b.ondblclick = () => loadFolders(folder.path);
        b.onclick = () => {
          confirmGate.next();
          folderBrowse.selected = folder.path;
          setOpaqueText($("#folderSelection"), folder.path);
          $("#folderConfirm").disabled = false;
          findElements(".folder-item", list).forEach((x) => x.classList.remove("selected"));
          b.classList.add("selected");
        };
        list.append(b);
      }
      if (!data.folders.length)
        setMessageHtml(list, `<div class="list-state">${messageHtml("common.noSubfolders", undefined, t)}</div>`);
    } catch (e) {
      if (!folderRequestGate.isCurrent(generation)) return;
      setMessageHtml(
        list,
        `<div class="list-state">${escapeHtml(httpErrorText(e, t, "workbench.projectUnavailable"))}</div>`,
      );
    }
  }
  function openFolderPicker() {
    if (
      !state.active &&
      state.newSessionProjectId &&
      projectsPort.businessProjects.get(state.newSessionProjectId)?.workspace
    )
      return;
    folderBrowse.selected = null;
    modal.show();
    loadFolders(
      state.projectless ? state.config.defaultCwd || "~/projects" : $("#projectPath").textContent || "~/projects",
    );
    $("#projectlessOption").classList.toggle("selected", state.projectless);
  }
  async function useSelectedFolder() {
    const path = folderBrowse.selected;
    if (!path) return;
    const button = $("#folderConfirm");
    const generation = confirmGate.next();
    const current = () => dialog.open && confirmGate.isCurrent(generation);
    button.disabled = true;
    try {
      if ((await applyWorkingFolder(path, current)) && current()) modal.close();
    } catch (error) {
      if (current())
        setMessageHtml(
          $("#folderList"),
          `<div class="list-state" role="alert">${escapeHtml(errorMessage(error))}</div>`,
        );
    } finally {
      if (current()) button.disabled = false;
    }
  }
  function useProjectless() {
    confirmGate.next();
    composerPort.saveComposerDraft();
    setProjectless();
    modal.close();
    startNewTask({ saveCurrentDraft: false });
  }
  function bind() {
    $("#projectButton").onclick = openFolderPicker;
    $("#projectlessOption").onclick = useProjectless;
    $("#folderGo").onclick = () => loadFolders($("#folderPathInput").value);
    $("#folderPathInput").oninput = () => {
      confirmGate.next();
      folderRequestGate.next();
      folderBrowse.selected = null;
      $("#folderConfirm").disabled = true;
    };
    $("#folderPathInput").onkeydown = (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        loadFolders($("#folderPathInput").value);
      }
    };
    $("#folderUp").onclick = () => folderBrowse.parent && loadFolders(folderBrowse.parent);
    $("#folderConfirm").onclick = () => void useSelectedFolder();
  }
  return {
    bind,
    openFolderPicker,
    useProjectless,
    get folderBrowse() {
      return folderBrowse;
    },
  };
}

function refreshWorkspaceComposerPlaceholder({
  $,
  t,
  state,
  activeCreation,
}: Pick<WorkspaceOptions, "$" | "t" | "state" | "activeCreation">) {
  if (creationSessionRoute()) {
    const creation = activeCreation();
    localizeAttribute(
      $("#prompt"),
      "placeholder",
      creation?.canUpdate
        ? "creation.updateHint"
        : creationSessionRoute()?.id
          ? "creation.sessionComposerHint"
          : "creation.startComposerHint",
      undefined,
      t,
    );
    return;
  }
  if (!state.active && state.composerMode === "local") {
    localizeAttribute($("#prompt"), "placeholder", "workbench.describeATaskAddFilesOrStartWithAnIdea", undefined, t);
    return;
  }
  const followUpType = state.active ? (state.active.source === "cloud" ? "cloud" : "local") : undefined;
  if (
    followUpType === "local" &&
    state.composerMode === "local" &&
    !state.goalMode &&
    !state.planMode &&
    state.placeholderText === null
  ) {
    localizeAttribute($("#prompt"), "placeholder", "composer.followUpHint", undefined, t);
    return;
  }
  setOpaqueAttribute(
    $("#prompt"),
    "placeholder",
    resolveComposerPlaceholder({
      followUpType,
      composerMode: state.composerMode,
      cloudStartingState: state.cloudStartingState,
      isBackgroundSubagentsPanelVisible: state.backgroundAgentsVisible,
      isGoalModeActive: state.goalMode,
      isPlanModeActive: state.planMode,
      placeholderText: state.placeholderText,
      isHome: !state.active,
    }),
  );
}

// Own workspace context and presentation while the folder picker manages directory navigation.
export function assembleWorkspace(options: WorkspaceOptions): WorkspacePort {
  const {
    $,
    t,
    state,
    viewUpdates,
    mutations,
    shortPath,
    titleOf,
    timelinePort,
    modelsPort,
    composerPort,
    startNewTask,
    projectsPort,
    goalsPort,
    queuePort,
  } = options;
  const workspaceContextRequestGate = createLatestRequestGate();
  const folderPicker = createWorkingFolderPicker(options, applyWorkingFolder, setProjectless);
  async function syncWorkspaceContext(path: string) {
    const requestId = workspaceContextRequestGate.next();
    try {
      const context = await readWorkspaceContext(path);
      if (!workspaceContextRequestGate.isCurrent(requestId) || state.projectless) return;
      mutations.set("workspaceContext", context);
      if (!state.active) timelinePort.showEmpty();
    } catch (error) {
      if (workspaceContextRequestGate.isCurrent(requestId) && !state.projectless) {
        const fallback = state.config.defaultCwd || state.config.home;
        // A deleted/restored browser folder is no longer a usable new-session destination.
        // Do not relocate an existing conversation, an explicit managed project, or a transient network failure.
        if (
          !state.active &&
          !state.newSessionProjectId &&
          fallback &&
          path !== fallback &&
          [400, 404].includes(errorStatus(error))
        ) {
          resetNewSessionWorkspace();
          return;
        }
        mutations.set("workspaceContext", {
          cwd: path,
          project: path.split("/").filter(Boolean).at(-1) || path,
          environment: "Local",
          branch: "No branch",
        });
        if (!state.active) timelinePort.showEmpty();
      }
    }
  }
  function syncProjectControl() {
    const button = $("#composerProjectButton"),
      picker = $("#conversationProjectPicker"),
      label = $("#composerProjectLabel"),
      hidden = Boolean(state.active) || !["workspace", "new", "task"].includes(parseWorkbenchRoute().page);
    const managed =
      !state.active &&
      state.newSessionProjectId &&
      projectsPort.businessProjects.get(state.newSessionProjectId)?.workspace;
    button.hidden = hidden;
    button.disabled = Boolean(managed);
    if (picker) picker.hidden = hidden || Boolean(managed);
    const caption = picker?.querySelector(".working-folder-label");
    if (caption) localizeText(caption, managed ? "projects.workspacePath" : "common.workingFolder", undefined, t);
    localizeAttribute(button, "aria-label", managed ? "projects.workspacePath" : "common.workingFolder", undefined, t);
    setOpaqueText(
      label,
      state.projectless
        ? t("common.noWorkingFolder")
        : $("#projectName").textContent || t("common.chooseWorkingFolder"),
    );
  }
  function applySelectedProjectWorkspace() {
    if (state.active || !state.newSessionProjectId) return;
    const workspace = projectsPort.businessProjects.get(state.newSessionProjectId)?.workspace;
    if (workspace?.state === "ready" && state.workspaceContext?.cwd !== workspace.path) setWorkspace(workspace.path);
  }

  const refreshComposerPlaceholder = () => refreshWorkspaceComposerPlaceholder(options);

  const deferredContext = deferredWorkspaceContext(syncWorkspaceContext, () => state.workspaceContext?.cwd);
  function setWorkspace(path: string, refreshProfiles = true) {
    const name = path.split("/").filter(Boolean).at(-1) || path,
      resolved = path.replace(/^~/, state.config.home);
    workspaceContextRequestGate.next();
    mutations.set("projectless", false);
    mutations.set("workspaceContext", { cwd: resolved, project: name, environment: "Local", branch: null });
    setOpaqueText($("#projectPath"), shortPath(path));
    setOpaqueText($("#projectName"), name);
    storage.set(STORAGE_KEYS.project, path);
    syncProjectControl();
    if (!state.active) timelinePort.showEmpty();
    if (!$("#summaryPanel").hidden) viewUpdates.request("details");
    deferredContext(resolved);
    if (state.connected && refreshProfiles) modelsPort.loadPermissionProfiles();
  }
  function setProjectless(refreshProfiles = true) {
    workspaceContextRequestGate.next();
    mutations.set("projectless", true);
    mutations.set("workspaceContext", null);
    setOpaqueText($("#projectPath"), "~");
    localizeText($("#projectName"), "common.tasks", undefined, t);
    storage.set(STORAGE_KEYS.project, "~");
    syncProjectControl();
    if (!state.active) {
      setOpaqueText($("#threadPath"), "");
      timelinePort.showEmpty();
    }
    if (!$("#summaryPanel").hidden) viewUpdates.request("details");
    if (state.connected && refreshProfiles) modelsPort.loadPermissionProfiles();
  }
  function resetNewSessionWorkspace() {
    if (state.config.projectless) setProjectless(false);
    else setWorkspace(state.config.defaultCwd || state.config.home || ".", false);
  }
  async function applyWorkingFolder(path: string, canAdopt = () => true) {
    const context = await readWorkspaceContext(path).catch((error) => {
      throw new Error(httpErrorText(error, t, "workbench.projectUnavailable"), { cause: error });
    });
    if (!canAdopt()) return false;
    composerPort.saveComposerDraft();
    setWorkspace(context.cwd);
    startNewTask({ saveCurrentDraft: false });
    viewUpdates.request("workbench");
    return true;
  }
  async function prepareBusinessSession(projectId: string | null) {
    if (!projectId) return;
    if (!projectsPort.businessProjects.ready) await projectsPort.businessProjects.load();
    if (!projectsPort.businessProjects.get(projectId)) throw new Error(t("errors.projectNotFound"));
    return projectsPort.businessProjects.workspace(projectId);
  }

  function renderHeader() {
    viewUpdates.request("workbench");
    goalsPort.syncGoalDialogSession();
    queuePort.renderMessageQueue();
    const t = state.active;
    if (!t) {
      viewUpdates.request("goals");
      viewUpdates.request("status");
      return;
    }
    setOpaqueText($("#threadTitle"), titleOf(t));
    if (t.projectless) {
      mutations.set("projectless", true);
      mutations.set("workspaceContext", null);
      localizeText($("#projectName"), "common.tasks", undefined);
      setOpaqueText($("#projectPath"), "~");
      setOpaqueText($("#threadPath"), "");
    } else {
      setOpaqueText($("#threadPath"), shortPath(t.cwd));
      if (state.workspaceContext?.cwd !== (t.cwd || state.config.home)) setWorkspace(t.cwd || state.config.home);
    }
    syncProjectControl();
    refreshComposerPlaceholder();
    setOpaqueText($("#threadSource"), t.source || "local");
    viewUpdates.request("goals");
    viewUpdates.request("status");
  }
  return {
    applySelectedProjectWorkspace,
    resetNewSessionWorkspace,
    bind: folderPicker.bind,
    openFolderPicker: folderPicker.openFolderPicker,
    async selectWorkbenchProject(path) {
      await applyWorkingFolder(path);
    },
    setProjectless,
    syncProjectControl,
    renderHeader,
    prepareBusinessSession,
    refreshComposerPlaceholder,
    setWorkspace,
    useProjectless: folderPicker.useProjectless,
    get folderBrowse() {
      return folderPicker.folderBrowse;
    },
  };
}

function deferredWorkspaceContext(load: (cwd: string) => void, current: () => string | undefined) {
  let pending: AbortController | undefined;
  onRelease(() => pending?.abort());
  return (cwd: string) => {
    pending?.abort();
    if (needsSessions()) return load(cwd);
    pending = new AbortController();
    whenSessions(pending.signal, () => {
      if (current() === cwd) load(cwd);
    });
  };
}
