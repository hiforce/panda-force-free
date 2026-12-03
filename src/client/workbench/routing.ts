import { harnessId } from "../../shared/engine/session-reference.js";
import type { WorkbenchRoutes } from "../contracts/workbench.js";
import { parseWorkbenchRoute, workbenchRouteSurface, type WorkbenchRoute } from "../navigation/workbench-route.js";

interface WorkbenchRoutingOptions {
  browser: Pick<Window, "location" | "history">;
  routes: WorkbenchRoutes;
  session(): {
    activeId?: string | null;
    connected: boolean;
    home?: string | null;
    projectId?: string | null;
  };
  creation(url: URL): { key: string } | null;
  saveDraft(scope: string): void;
  restoreDraft(): void;
  parkComposer(): void;
  closeSidebar(): void;
  invalidateRender(): void;
  render(): void;
}

const legacyRoutes = new Map([
  ["/settings/templates", "/skills/writing"],
  ["/settings/publishing-styles", "/publish"],
]);

/** Owns URL transitions and the pending session read. The shell supplies view effects and domain commands. */
export function createWorkbenchRouting({
  browser: { location, history },
  routes,
  session,
  creation,
  saveDraft,
  restoreDraft,
  parkComposer,
  closeSidebar,
  invalidateRender,
  render,
}: WorkbenchRoutingOptions) {
  let url = new URL(location.href);
  let route = parseWorkbenchRoute(url);
  let routing = false;
  let opening: { id: string } | undefined;
  let unavailableId = "";

  function updateUrl(path: string, replace = false) {
    if (location.pathname + location.search + location.hash !== path)
      history[replace ? "replaceState" : "pushState"]({ pandaForce: true }, "", path);
  }

  function loadRouteTask() {
    const { id, page } = route;
    const { activeId, connected, home } = session();
    if (
      page !== "task" ||
      !id ||
      activeId === id ||
      (!connected && !harnessId(id)) ||
      !home ||
      opening?.id === id ||
      unavailableId === id
    )
      return;
    const attempt = { id };
    opening = attempt;
    void routes
      .openThread(id)
      .then((ok) => {
        // A superseded startup read can return false after an empty session has already been opened.
        if (!ok && opening === attempt && route.page === "task" && route.id === id && session().activeId !== id) {
          unavailableId = id;
          render();
        }
      })
      .finally(() => {
        if (opening === attempt) opening = undefined;
      });
  }

  function navigate(path: string, { replace = false, readSession = true } = {}) {
    path = legacyRoutes.get(path) ?? path;
    const destination = new URL(path.startsWith("/") ? path : "/" + path, location.origin);
    if (destination.origin !== location.origin) return;
    const next = parseWorkbenchRoute(destination);
    const previousCreation = creation(url);
    const nextCreation = creation(destination);
    const creationChanged = previousCreation?.key !== nextCreation?.key;
    if (creationChanged) {
      // The browser may already show the destination after popstate. Save using the departing view.
      const current = session();
      if (previousCreation) saveDraft(previousCreation.key);
      else if (workbenchRouteSurface(url, route) !== "workspace")
        saveDraft(current.activeId || "new:" + (current.projectId || "personal"));
      parkComposer();
    }
    routing = true;
    try {
      unavailableId = "";
      if (workbenchRouteSurface(destination, next) === "workspace") parkComposer();
      // Returning home invalidates a pending thread read even when no session has loaded yet.
      if (
        !creationChanged &&
        ["workspace", "memory-source"].includes(next.page) &&
        (session().activeId || route.page === "task")
      ) {
        opening = undefined;
        routes.startNewTask({ keepRoute: true });
      }
      if (next.page !== "settings") {
        routes.hideSettings();
        updateUrl(destination.pathname + destination.search + destination.hash, replace);
      }
      route = next;
      url = destination;
      // The timeline must read the destination before resetting its state and draft.
      if (creationChanged) {
        opening = undefined;
        routes.startNewTask({ saveCurrentDraft: false, keepRoute: true });
      }
      invalidateRender();
      closeSidebar();
      render();
      if (previousCreation && !nextCreation) restoreDraft();
      if (next.page === "settings")
        routes.openSettings(next.id || "general-settings", { route: destination.pathname + destination.search });
      if (next.page === "task" && readSession) loadRouteTask();
    } finally {
      routing = false;
    }
  }

  function threadOpened(id: string) {
    if (route.page === "memory-source" || (routing && route.page !== "task")) return;
    navigate("/task/" + encodeURIComponent(id), { readSession: false });
  }

  return {
    navigate,
    threadOpened,
    loadRouteTask,
    get route(): WorkbenchRoute {
      return route;
    },
    get url() {
      return url;
    },
    get sessionUnavailable() {
      return Boolean(unavailableId && unavailableId === route.id);
    },
    clearRecoveredSession() {
      if (!unavailableId || unavailableId !== session().activeId) return false;
      unavailableId = "";
      return true;
    },
    taskStarted() {
      if (routing) return;
      opening = undefined;
      route = { page: "new", id: "", cwd: "", projectId: "", documentId: "" };
      const projectId = session().projectId;
      updateUrl("/new" + (projectId ? "?project=" + encodeURIComponent(projectId) : ""));
      url = new URL(location.href);
      closeSidebar();
      render();
    },
    initialize() {
      if (location.pathname === "/" || route.page !== "new") return;
      routing = true;
      try {
        routes.startNewTask();
      } finally {
        routing = false;
      }
    },
  };
}
