import { errorMessage } from "../../shared/errors.js";
import { threadLastActivityAt } from "../../shared/engine/session-activity.js";
import { requireElement } from "../core/dom.js";
import { getBrowserI18n, messageHtml, setMessageHtml } from "../i18n/index.js";
import { createSidebarSessionBrowser } from "./browser.js";
import type { SidebarOptions, SidebarSession } from "./contracts.js";
import { createSidebarDeletion } from "./deletion.js";
import { sidebarSessionGroups } from "./groups.js";
import { createSidebarMenus } from "./menus.js";
import { createSidebarPreferences } from "./preferences.js";
import { createSidebarProjectContext, startSidebarProjectSession } from "./project-context.js";
import { createSidebarRows } from "./rows.js";
import { createSidebarGroups } from "./view.js";
import { createSidebarVisibility } from "./visibility.js";

const PAGE_SIZE = 5;

export function createThreadSidebar(options: SidebarOptions) {
  const { sessions, state, catalog, navigation, commands, notices, t, onRender } = options;
  if (!sessions) throw new Error("Session sidebar requires the session mutation capability");
  const preference = createSidebarPreferences();
  const project = createSidebarProjectContext(options);
  const visibility = createSidebarVisibility(options, preference, renderThreads);
  const deleteSession = createSidebarDeletion(options, preference.discardSessionPin, renderThreads);
  const associateProject = navigation.associateProject;
  const menus = createSidebarMenus({
    t,
    projectPinned: (key) => preference.pinnedProjects.has(key),
    sessionPinned: (id) => preference.pinnedSessions.has(id),
    createProjectSession: (key) => startSidebarProjectSession(key, options),
    setProjectPin: setProjectPinned,
    toggleSessionPin: (id) => {
      preference.toggleSessionPin(id);
      renderThreads();
    },
    hideProject: catalog ? undefined : visibility.hide,
    forkSession: (thread) => {
      void commands
        .submitNativeSlashCommand(thread, "fork")
        .catch((error: unknown) => notices.addPersistentError(errorMessage(error) || String(error)));
    },
    associateProject: associateProject
      ? { run: associateProject, assigned: (id) => Boolean(catalog?.assignment(id)) }
      : undefined,
    deleteSession,
  });
  const rows = createSidebarRows(options, menus.openSession);
  const browser = catalog
    ? createSidebarSessionBrowser({
        catalog,
        directoryRoots: () => state.config.sessionDirectoryRoots,
        t,
        appendRows: rows,
        onError: (error) => notices.addPersistentError(errorMessage(error)),
        onRender: menus.refresh,
      })
    : null;
  const renderGroup = createSidebarGroups(options, project.projectName, {
    openProjectMenu: menus.openProject,
    expanded: preference.rememberExpansion,
    renderUnassigned: browser?.render,
    appendRows: rows,
    showMore: (key, limit) => {
      preference.limits.set(key, limit + PAGE_SIZE);
      preference.expansion[key] = true;
      renderThreads();
    },
  });

  function renderThreads() {
    onRender?.();
    const list = requireElement("#threadList");
    if (catalog ? !catalog.ready : visibility.snapshot.revision < 0) {
      browser?.detach();
      menus.close();
      setMessageHtml(list, `<div class="list-state">${messageHtml("common.loadingProjects2", undefined, t)}</div>`);
      return;
    }
    const query = requireElement("#threadSearch").value.trim().toLowerCase();
    const groups = sidebarSessionGroups<SidebarSession>({
      sessions: catalog ? catalog.sessions() : state.threads,
      allSessions: state.threads,
      projects: catalog?.projects(),
      query,
      hidden: visibility.snapshot.hiddenProjects,
      pinnedSessions: preference.pinnedSessions,
      pinnedProjects: preference.pinnedProjects,
      expansion: preference.expansion,
      activeSession: state.active?.id,
      currentProject: project.currentProject(),
      pageSize: PAGE_SIZE,
      limits: preference.limits,
      projectKey: project.projectKey,
      projectName: project.projectName,
      title: options.display.titleOf,
      activity: threadLastActivityAt,
      compare: (left, right) => getBrowserI18n().format.compare(left, right),
    });
    if (!groups.some(({ key }) => key === "__tasks__")) browser?.detach();
    setMessageHtml(list, "");
    for (const group of groups) list.append(renderGroup(group, query));
    if (!list.children.length)
      setMessageHtml(
        list,
        `<div class="list-state">${messageHtml(query ? "common.noMatchingTasks" : "common.noVisibleProjects", undefined, t)}</div>`,
      );
    menus.refresh();
  }

  function setProjectPinned(key: string, pinned: boolean) {
    preference.setProjectPin(key, pinned);
    renderThreads();
  }

  return {
    dispose: () => {
      browser?.detach();
      menus.dispose();
    },
    renderThreads,
    refreshSessionMenu: menus.refresh,
    openSessionMenu(id: string, trigger: HTMLElement) {
      const session = catalog ? catalog.sessionForMenu(id) : state.threads.find((thread) => thread.id === id);
      if (session) menus.openSession(session, trigger);
    },
    applyProjectVisibility: visibility.apply,
    loadProjectVisibility: visibility.load,
    setProjectHidden: visibility.setHidden,
    toggleProjectPinned: (key: string) => setProjectPinned(key, !preference.pinnedProjects.has(key)),
    isProjectPinned: (key: string) => preference.pinnedProjects.has(key),
  };
}
