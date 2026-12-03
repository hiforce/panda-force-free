import { directoryKey, sessionMatches } from "../../shared/engine/session-discovery.js";
import { escapeHtml as escape } from "../../shared/html.js";
import { codexIcon } from "../core/codex-icons.js";
import { threadLastActivityAt } from "../conversation-history/policy.js";
import { closestElement, findElement } from "../core/dom.js";
import { messageAttributes, messageHtml, setMessageHtml } from "../i18n/index.js";
import { projectOverviewHeading } from "../ui/project-overview.js";
import { createProjectDirectory } from "../projects/directory.js";
import { SESSION_PAGE_SIZE } from "../conversation-history/discovery.js";
import { sessionListStatus } from "./session-list-status.js";
import {
  focusSessionPage,
  sessionPageControls,
  sessionRows,
  WorkbenchSessionPages,
  type SessionListCriteria,
  type SessionRowStatus,
} from "./session-pages.js";
import type { DataView } from "../../shared/data-view.js";
import type { SessionSummary } from "../../shared/engine/types.js";
import type { MessageId } from "../../shared/i18n/messages.js";
import type { WorkbenchOptions } from "../contracts/workbench.js";

type WorkbenchViewsOptions = Pick<WorkbenchOptions, "state" | "t" | "catalog" | "identityKey"> & {
  isProjectPinned: WorkbenchOptions["sessions"]["isProjectPinned"];
  taskStatus: WorkbenchOptions["sessions"]["deriveSessionStatus"];
  hasPendingApproval: WorkbenchOptions["sessions"]["hasPendingApproval"];
  content: HTMLElement;
  viewState: SessionListCriteria;
  afterSessionListRender?: () => void;
};

/** Owns a cohesive workbench presentation surface. */
export function createWorkbenchViews({
  state,
  t,
  catalog,
  isProjectPinned,
  taskStatus,
  hasPendingApproval,
  content,
  viewState,
  identityKey,
  afterSessionListRender = () => {},
}: WorkbenchViewsOptions) {
  function button(label: MessageId, action: string, attrs = "", primary = false) {
    return `<button type="button" class="wb-button${primary ? " primary" : ""}" data-wb="${action}" ${attrs}>${messageHtml(label, undefined, t)}</button>`;
  }
  function allProjects() {
    return catalog
      .projects()
      .sort(
        (a, b) =>
          Number(isProjectPinned("project:" + b.id)) - Number(isProjectPinned("project:" + a.id)) ||
          a.name.localeCompare(b.name),
      );
  }
  function visibleThreads() {
    return catalog.sessions();
  }
  const status: SessionRowStatus = (thread) =>
    sessionListStatus(thread.status, taskStatus(thread)?.state, hasPendingApproval(thread.id));
  const taskRows = (list: readonly DataView<SessionSummary>[], projectId = "", showProjectFolder = false) =>
    sessionRows(list, { t, catalog, status }, projectId, showProjectFolder);
  function heading(title: MessageId, description: MessageId, action = "") {
    return `<header class="wb-page-heading"><div><h1>${messageHtml(title, undefined, t)}</h1><p>${messageHtml(description, undefined, t)}</p></div>${action}</header>`;
  }
  function renderTasks() {
    setMessageHtml(
      content,
      `<header class="wb-page-heading wb-sessions-toolbar">
        <div class="wb-sessions-title"><h1>${messageHtml("common.sessions", undefined, t)}</h1><div id="wbSessionCount"></div></div>
        <button type="button" class="wb-button primary wb-session-create" data-wb="new" ${messageAttributes("aria-label", "common.newSession", undefined, t)} ${messageAttributes("title", "common.newSession", undefined, t)}>
          ${codexIcon("plus")}${messageHtml("common.newSession", undefined, t)}
        </button>
        <div class="wb-form wb-session-filters">
          <label class="wb-field"><span class="wb-control-with-icon">${codexIcon("search")}<input id="wbTaskSearch" type="search" ${messageAttributes("placeholder", "workbench.searchSessions", undefined, t)} ${messageAttributes("aria-label", "common.searchSessions", undefined, t)} value="${escape(viewState.query)}"></span></label>
          <select class="wb-select" id="wbTaskFilter" ${messageAttributes("aria-label", "common.sessionStatus", undefined, t)}>${(["all", "common.inProgress", "workbench.needsReview", "common.failed", "common.ready", "sessions.completed"] as const).map((value) => `<option value="${value}" data-pf-message="${value === "all" ? "common.allSessions" : value}" ${value === viewState.filter ? "selected" : ""}>${escape(t(value === "all" ? "common.allSessions" : value))}</option>`).join("")}</select>
        </div>
      </header><div id="wbTaskResults"></div>`,
    );
    renderTaskResults();
  }
  const taskPages = new WorkbenchSessionPages(content, viewState, catalog, {
    t,
    status,
    rows: taskRows,
    rendered: afterSessionListRender,
  });
  const renderTaskResults = () => taskPages.render();
  const projectDirectory = createProjectDirectory({
    root: content,
    t,
    catalog,
    isProjectPinned,
    identityKey: identityKey!,
  });
  const renderProjects = projectDirectory.render;
  const projectSessionFilters = new Map<string, { search: string; directory: string | undefined; page: number }>();
  function projectSessionFilter(id: string) {
    let filter = projectSessionFilters.get(id);
    if (!filter) {
      filter = { search: "", directory: undefined, page: 0 };
      projectSessionFilters.set(id, filter);
    }
    return filter;
  }
  function renderProjectSessionResults() {
    const project = allProjects().find((entry) => entry.id === viewState.route.id);
    if (!project) return;
    const filter = projectSessionFilter(project.id);
    const list = project.threads.filter(
      (session) => !catalog.wasHistorySessionRemoved(session.id) && sessionMatches(session, filter),
    );
    list.sort((a, b) => threadLastActivityAt(b) - threadLastActivityAt(a) || a.id.localeCompare(b.id));
    filter.page = Math.min(filter.page, Math.max(0, Math.ceil(list.length / SESSION_PAGE_SIZE) - 1));
    const directoryPicker = findElement("#projectSessionDirectory");
    directoryPicker?.closest(".project-session-filter")?.toggleAttribute("data-active", filter.directory !== undefined);
    const selectedFolder = filter.directory === undefined ? "" : filter.directory || t("common.noWorkingFolder");
    const folderSummary = selectedFolder
      ? `<span class="project-session-filter-value" title="${escape(selectedFolder)}" data-i18n-ignore>${escape(selectedFolder)}</span>`
      : "";
    setMessageHtml(
      findElement("#projectSessionCount"),
      messageHtml("sessions.count", { count: list.length }, t) + folderSummary,
    );
    setMessageHtml(
      findElement("#projectSessionResults"),
      taskRows(
        list.slice(filter.page * SESSION_PAGE_SIZE, (filter.page + 1) * SESSION_PAGE_SIZE),
        project.id,
        Boolean(directoryPicker),
      ) + sessionPageControls(t, filter.page, list.length, false),
    );
    afterSessionListRender();
  }
  function searchProjectSessions(value: string) {
    const filter = projectSessionFilter(viewState.route.id);
    filter.search = value;
    filter.page = 0;
    renderProjectSessionResults();
  }
  function filterProjectDirectory(value: string) {
    const filter = projectSessionFilter(viewState.route.id);
    filter.directory = value === "*" ? undefined : value;
    filter.page = 0;
    renderProjectSessionResults();
  }
  content.addEventListener("click", (event) => {
    const action = closestElement("[data-session-page]", event.target)?.dataset.sessionPage;
    if (!action) return;
    const step = action === "previous" ? -1 : 1;
    if (viewState.route.page === "tasks") {
      taskPages.step(action);
    } else if (viewState.route.page === "project") {
      const filter = projectSessionFilter(viewState.route.id);
      filter.page = Math.max(0, filter.page + step);
      renderProjectSessionResults();
      focusSessionPage(content, "#projectSessionResults");
    }
  });
  function renderProject() {
    const p = allProjects().find((p) => p.id === viewState.route.id);
    if (!p) {
      setMessageHtml(
        content,
        heading(
          catalog.ready ? "workbench.projectUnavailable" : "common.loadingProjects2",
          "common.chooseAProjectToContinue",
          button("common.projects", "route", 'data-route="projects"'),
        ),
      );
      return;
    }
    const filter = projectSessionFilter(p.id);
    const directories = [
      ...new Set(
        p.threads
          .filter((session) => !catalog.wasHistorySessionRemoved(session.id))
          .map((session) => directoryKey(session.cwd || "")),
      ),
    ].sort();
    const multipleFolders = directories.length > 1;
    if (!multipleFolders || (filter.directory !== undefined && !directories.includes(filter.directory)))
      filter.directory = undefined;
    const workspacePath = p.workspace?.path;
    const sharedFolder =
      directories.length === 1 && directories[0] !== directoryKey(workspacePath || "") ? directories[0] : "";
    const workspaceInfo =
      workspacePath || sharedFolder
        ? `<details class="project-session-location"><summary>${codexIcon("folderOpen")}${messageHtml(workspacePath ? "projects.workspacePath" : "common.workingFolder", undefined, t)}</summary>${workspacePath ? `<code data-i18n-ignore>${escape(workspacePath)}</code>` : ""}${sharedFolder ? `${workspacePath ? `<span>${messageHtml("common.workingFolder", undefined, t)}</span>` : ""}<code data-i18n-ignore>${escape(sharedFolder)}</code>` : ""}${p.workspace?.state === "preparing" ? `<p role="status">${messageHtml("projects.workspacePreparing", undefined, t)}</p>` : ""}</details>`
        : "";
    const folderPicker = multipleFolders
      ? `<label class="project-session-filter wb-button">${codexIcon("slidersHorizontal")}<select id="projectSessionDirectory" ${messageAttributes("aria-label", "sessions.filterByWorkingFolder", undefined, t)} ${messageAttributes("title", "sessions.filterByWorkingFolder", undefined, t)}><option value="*" data-pf-message="sessions.allDirectories">${escape(t("sessions.allDirectories"))}</option>${directories
          .map(
            (path) =>
              `<option value="${escape(path)}" ${path === filter.directory ? "selected" : ""}>${escape(path || t("common.noWorkingFolder"))}</option>`,
          )
          .join("")}</select></label>`
      : "";
    const projectId = escape(p.id);
    setMessageHtml(
      content,
      `<section class="project-overview project-sessions-view">${projectOverviewHeading(t, p.id, p, "", "sessions")}
        <h2 class="sr-only">${messageHtml("workbench.projectSessions", undefined, t)}</h2>
        <div class="project-session-tools wb-form">
          <label class="wb-field"><span class="wb-control-with-icon">${codexIcon("search")}<input id="projectSessionSearch" type="search" ${messageAttributes("aria-label", "common.searchSessions", undefined, t)} ${messageAttributes("placeholder", "workbench.searchSessions", undefined, t)} value="${escape(filter.search)}"></span></label>
          ${folderPicker}
          <button type="button" class="wb-button project-session-link" data-wb="project-link" data-project-id="${projectId}" ${messageAttributes("aria-label", "common.linkExistingSessions", undefined, t)} ${messageAttributes("title", "common.linkExistingSessions", undefined, t)}>${codexIcon("link")}${messageHtml("common.linkExistingSessions", undefined, t)}</button>
          <button type="button" class="wb-button primary project-session-new" data-wb="project-new" data-project-id="${projectId}" ${messageAttributes("aria-label", "common.newSession", undefined, t)} ${messageAttributes("title", "common.newSession", undefined, t)}>${codexIcon("plus")}${messageHtml("creative.new", undefined, t)}</button>
        </div>
        <p id="projectSessionCount" class="project-session-count" role="status"></p>
        <div id="projectSessionResults"></div>
        ${workspaceInfo}
      </section>`,
    );
    renderProjectSessionResults();
  }
  function renderConnections() {
    setMessageHtml(
      content,
      heading("common.connections", "common.yourToolsWithClearCapabilitiesAndConnectionStatus") +
        `<div class="wb-project-grid"><article class="wb-card"><div class="wb-section-heading"><h2 data-i18n-ignore>${escape(state.config.engine?.name || "Codex")}</h2><span class="wb-status">${messageHtml(state.connected ? "common.connected" : "common.disconnected", undefined, t)}</span></div><p>${messageHtml("workbench.yourCurrentExecutionEngineModelAuthenticationIsSeparateFromYour", undefined, t)}</p>${button("common.modelAndPermissions", "settings", 'data-page="agent"')}${button("common.usage", "settings", 'data-page="usage"')}</article></div>`,
    );
  }
  function renderDeliverables() {
    setMessageHtml(
      content,
      heading("common.deliverables", "common.inspectFilesInTheirTaskContext") +
        `<div class="wb-card"><h2>${messageHtml("workbench.filesFromYourSessions", undefined, t)}</h2><p>${messageHtml("workbench.openASessionToBrowseAndPreviewFilesFromIts", undefined, t)}</p>${button("common.browseSessionFiles", "files")}${button("common.sessions", "route", 'data-route="tasks"')}</div>`,
    );
  }
  return {
    button,
    allProjects,
    visibleThreads,
    status,
    taskRows,
    heading,
    renderTasks,
    renderTaskResults,
    leaveSessionList: () => taskPages.leave(),
    renderProjects,
    renderProject,
    renderProjectSessionResults,
    searchProjectSessions,
    filterProjectDirectory,
    renderConnections,
    renderDeliverables,
  };
}
