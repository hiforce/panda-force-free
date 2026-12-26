import { activateRouteStyles } from "../startup/interface-styles.js";
import { routeEvent } from "../core/route-demand.js";
import { parkMessageComposer } from "../composer/message-composer-placement.js";
import { captureRenderFocus, restoreRenderFocus } from "../ui/render-focus.js";
import { createWorkbenchRefresh } from "./refresh.js";
import { escapeHtml as escape } from "../../shared/html.js";
import { requireElement } from "../core/dom.js";
import { localizeText, setMessageHtml, setOpaqueText } from "../i18n/index.js";
import { createWorkbenchDialogs } from "./dialogs.js";
import { createWorkbenchProjectContext } from "./project-context.js";
import { createWorkbenchRouting } from "./routing.js";
import { createWorkbenchViews } from "./views.js";

import { codexIcon } from "../core/codex-icons.js";
import { storage } from "../core/storage.js";
import { createWorkbenchFrame } from "../workbench-chrome/frame.js";
import { workbenchRouteSurface, workbenchView } from "../navigation/workbench-route.js";

import { mountConversationLayout } from "./conversation-layout.js";
import { bindWorkbenchEvents } from "./events.js";
import { mountPrimaryNavigation, workbenchPageLabels } from "./primary-navigation.js";
import type { MessageId } from "../../shared/i18n/messages.js";
import type { WorkbenchOptions } from "../contracts/workbench.js";
import type { WorkbenchView } from "../../shared/workbench-routes.js";
import type { WorkbenchPort } from "../contracts/project-ports.js";

const INTRO_KEY = "panda-force-introduction-dismissed";

function renderUnavailableSession(
  content: HTMLElement,
  id: string,
  heading: ReturnType<typeof createWorkbenchViews>["heading"],
  button: ReturnType<typeof createWorkbenchViews>["button"],
) {
  setMessageHtml(
    content,
    heading(
      "common.sessionUnavailable",
      "common.returnToSessionsOrRetryThisSession",
      button("common.sessions", "route", 'data-route="tasks"'),
    ) + button("common.retrySession", "task", `data-id="${escape(id)}"`),
  );
}

function syncDocumentNavigationFocus(
  route: ReturnType<typeof createWorkbenchRouting>["route"],
  standaloneDocumentFocus: boolean,
) {
  const project = route.page === "project" || (route.page === "publish" && Boolean(route.projectId));
  const active = standaloneDocumentFocus || project;
  if (document.body.dataset.documentNavigationFocus === String(active)) return;
  document.body.dataset.documentNavigationFocus = String(active);
  dispatchEvent(new CustomEvent("panda-force:document-focus-changed", { detail: active }));
}

export function createWorkbench({
  state,
  t,
  i18n,
  preparation,
  identityKey,
  catalog,
  routes,
  actions: shellActions,
  sessions,
  projects,
  features: surfaces,
  signals,
}: WorkbenchOptions): WorkbenchPort["workbench"] {
  createWorkbenchFrame(t);
  const notifications = surfaces.notifications(navigate);
  const layout = mountConversationLayout();
  const { view, content, hero } = layout;
  let standaloneDocumentFocus = false;
  const documents = surfaces.documents((active) => {
    standaloneDocumentFocus = active;
    syncNavigationFocus();
  });
  const navigation = surfaces.navigation({
    navigate,
    mountComposer: (host, project, closed, options) => composerMount(host, project, closed, options),
    updateCreation: () => creationWorkspace.update(),
  });
  const tools = surfaces.tools(navigate);
  const renderNavigation = mountPrimaryNavigation(t, signals.restricted, navigation.botNavigation, tools);
  let query = "",
    filter = "all";
  const routeOwner = createWorkbenchRouting({
    browser: window,
    routes,
    session: () => ({
      activeId: state.active?.id,
      connected: state.connected,
      home: state.config.home,
      projectId: state.newSessionProjectId,
    }),
    creation: signals.creationRoute,
    saveDraft: surfaces.saveDraft,
    restoreDraft: surfaces.restoreDraft,
    parkComposer: () => parkMessageComposer({ blur: true }),
    closeSidebar: shellActions.closeSidebar,
    invalidateRender: () => refreshState.invalidate(),
    render,
  });
  const pageLabel = (): MessageId =>
    routeOwner.route.page === "tools"
      ? tools.label(routeOwner.route.id) || "remoteTools.unavailableTitle"
      : workbenchPageLabels[routeOwner.route.page] || "common.workspace";
  const {
    button,
    allProjects,
    visibleThreads,
    status,
    heading,
    renderTasks,
    renderTaskResults,
    leaveSessionList,
    renderProjects,
    renderProject,
    searchProjectSessions,
    filterProjectDirectory,
    renderConnections,
    renderDeliverables,
  } = createWorkbenchViews({
    state,
    t,
    catalog,
    isProjectPinned: sessions.isProjectPinned,
    taskStatus: sessions.deriveSessionStatus,
    hasPendingApproval: sessions.hasPendingApproval,
    afterSessionListRender: sessions.refreshSessionMenu,
    content,
    identityKey,
    viewState: {
      get route() {
        return routeOwner.route;
      },
      get query() {
        return query;
      },
      get filter() {
        return filter;
      },
    },
  });
  const projectContext = createWorkbenchProjectContext({
    state,
    catalog,
    t,
    button,
    icon: codexIcon,
    startNewTask: (options) => routes.startNewTask(options),
  });
  const sessionViews = surfaces.conversation({
    navigate,
    openSession,
    visibleThreads,
    allProjects,
    status,
  });
  const { creationWorkspace, composerMount, gadgetHome } = sessionViews;
  const registry = surfaces.register({ content, documents, tools, navigation, conversation: sessionViews });

  const syncNavigationFocus = () => syncDocumentNavigationFocus(routeOwner.route, standaloneDocumentFocus);

  let lastRoute = "";
  function render() {
    if (lastRoute !== location.href) {
      lastRoute = location.href;
      activateRouteStyles(routeOwner.route.page);
      window.dispatchEvent(new Event(routeEvent));
    }
    const { route, url: routeUrl } = routeOwner;
    if (route.page !== "tasks") leaveSessionList();
    const focus = captureRenderFocus(view);
    const conversation = !routeOwner.sessionUnavailable && workbenchRouteSurface(routeUrl, route) !== "workspace";
    const url = new URL(location.href);
    const creation = signals.creationRoute(url);
    const activeView = workbenchView(route, routeUrl, url, creation);
    registry.hideInactive(activeView);
    layout.setRoute(route, routeUrl);
    document.title = `PandaForce · ${t(pageLabel())}`;
    layout.sync(conversation, {
      projectControl: projectContext.element,
      hidePicker: Boolean(state.active || catalog.get(state.newSessionProjectId || "")?.workspace),
      newSession: route.page === "new" && !state.active,
      dockComposer: () => signals.creationRoute()?.id !== "",
    });
    renderPage(activeView, conversation, creation, url);
    syncNavigationFocus();
    renderNavigation(route);
    if (!conversation) localizeText(requireElement("#threadTitle"), pageLabel(), undefined, t);
    if (!conversation) setOpaqueText(requireElement("#threadPath"), "");
    projectContext.render(route.page);
    signals.onViewChange();
    restoreRenderFocus(view, focus);
  }
  const views: Partial<Record<WorkbenchView, () => void>> = {
    tasks: renderTasks,
    projects: renderProjects,
    "project-sessions": renderProject,
    connections: renderConnections,
    task: () => renderUnavailableSession(content, routeOwner.route.id, heading, button),
  };
  function renderPage(
    active: WorkbenchView,
    conversation: boolean,
    creation: ReturnType<WorkbenchOptions["signals"]["creationRoute"]>,
    url: URL,
  ) {
    if (creation) {
      registry.scheduleCreation(creation.key);
      return;
    }
    setMessageHtml(hero, "");
    if (active === "workspace" || !conversation) {
      if (!registry.show(active, routeOwner.route, routeOwner.url, url)) (views[active] || renderDeliverables)();
    }
  }
  function navigate(path: string, options?: { replace?: boolean }) {
    routeOwner.navigate(path, options);
  }
  function openSession(id: string) {
    navigate("/task/" + encodeURIComponent(id));
  }
  const refreshState = createWorkbenchRefresh({
    state,
    catalog,
    sessions,
    routeOwner,
    render,
    locale: () => i18n.locale,
    sessionProject: projectContext.sessionProject,
    status,
    creation: {
      active: () => Boolean(signals.creationRoute()),
      update: () => creationWorkspace.update(),
    },
  });
  const { refresh } = refreshState;
  const dialogs = createWorkbenchDialogs({
    t,
    labels: workbenchPageLabels,
    allProjects,
    visibleThreads,
    preparation,
    mountContentSearch: surfaces.mountContentSearch,
  });
  const { openSearch } = dialogs;
  const keyboard = bindWorkbenchEvents({
    t,
    navigate,
    openSession,
    startCreation: () => {
      navigate("create");
      creationWorkspace.startFresh();
    },
    routes,
    projects,
    sessions,
    shell: shellActions,
    catalog,
    dialogs,
    introduction: {
      hasSession: () => Boolean(state.active),
      dismiss: () => {
        storage.set(INTRO_KEY, "1");
        render();
      },
    },
    refresh,
    filters: {
      setTaskQuery: (value) => {
        query = value;
        renderTaskResults();
      },
      setTaskFilter: (value) => {
        filter = value;
      },
      renderTaskResults,
      searchProjectSessions,
      filterProjectDirectory,
    },
  });
  i18n.subscribe(() => {
    // Bindings update owned copy in place, preserving search focus and selection.
    document.title = `PandaForce · ${t(pageLabel())}`;
    i18n.bindings.refresh();
    notifications.render();
    gadgetHome.refresh();
  });
  routeOwner.initialize();
  render();
  return {
    refresh,
    navigate,
    threadOpened: routeOwner.threadOpened,
    taskStarted: routeOwner.taskStarted,
    rememberProject: refresh,
    openSearch,
    keyboard,
    get route() {
      return routeOwner.route;
    },
  };
}
