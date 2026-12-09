import { isMessageId } from "../i18n/index.js";
import { closestElement, requireElement } from "../core/dom.js";
import { workbenchLinkPath } from "../navigation/workbench-route.js";
import type { Translate } from "../../shared/i18n/messages.js";
import type { BusinessProjects } from "../contracts/features.js";
import type {
  ProjectActions,
  WorkbenchRoutes,
  WorkbenchSessionList,
  WorkbenchShellActions,
} from "../contracts/workbench.js";

interface WorkbenchEventsOptions {
  t: Translate;
  navigate(path: string, options?: { replace?: boolean }): void;
  openSession(id: string): void;
  startCreation(): void;
  routes: Pick<WorkbenchRoutes, "startNewTask">;
  projects: ProjectActions;
  sessions: Pick<WorkbenchSessionList, "openSessionMenu" | "toggleProjectPinned">;
  shell: Pick<WorkbenchShellActions, "chooseFolder" | "openFiles">;
  catalog: Pick<BusinessProjects, "get">;
  dialogs: { readonly open: boolean; close(): void; openSearch(): void; showActionError(error: unknown): void };
  introduction: { hasSession(): boolean; dismiss(): void };
  refresh(): void;
  filters: {
    setTaskQuery(value: string): void;
    setTaskFilter(value: string): void;
    renderTaskResults(): void;
    searchProjectSessions(query: string): void;
    filterProjectDirectory(path: string): void;
  };
}

export function bindWorkbenchEvents({
  t,
  navigate,
  openSession,
  startCreation,
  routes,
  projects,
  sessions,
  shell,
  catalog,
  dialogs,
  introduction,
  refresh,
  filters,
}: WorkbenchEventsOptions) {
  const commands = new Map<string, (element: HTMLElement) => void | Promise<void>>([
    ["close", () => dialogs.close()],
    [
      "route",
      ({ dataset }) => {
        if (dataset.route === "create") startCreation();
        else if (dataset.route) navigate(dataset.route);
      },
    ],
    [
      "new",
      () => {
        routes.startNewTask();
      },
    ],
    [
      "task",
      ({ dataset }) => {
        if (dataset.id) openSession(dataset.id);
      },
    ],
    [
      "project",
      ({ dataset }) => {
        if (dataset.projectId) navigate("/project?id=" + encodeURIComponent(dataset.projectId));
      },
    ],
    ["create-project", () => projects.edit()],
    ["project-edit", ({ dataset }) => projects.edit(catalog.get(dataset.projectId || ""))],
    ["project-link", ({ dataset }) => projects.associate(dataset.projectId || null)],
    [
      "session-options",
      (element) => {
        if (element.dataset.id) sessions.openSessionMenu(element.dataset.id, element);
      },
    ],
    [
      "session-project",
      ({ dataset }) => {
        if (dataset.id) return projects.associateSession(dataset.id);
      },
    ],
    [
      "project-new",
      ({ dataset }) => {
        routes.startNewTask({ projectId: dataset.projectId });
      },
    ],
    ["folder", () => shell.chooseFolder()],
    ["settings", ({ dataset }) => navigate("/settings/" + (dataset.page || "general-settings"))],
    ["search", () => dialogs.openSearch()],
    [
      "template",
      ({ dataset }) => {
        if (!dataset.template || !isMessageId(dataset.template)) return;
        if (introduction.hasSession()) routes.startNewTask();
        const input = requireElement("#prompt");
        input.value = t(dataset.template);
        input.dispatchEvent(new Event("input", { bubbles: true }));
        input.focus();
      },
    ],
    [
      "running",
      () => {
        filters.setTaskFilter("common.inProgress");
        navigate("tasks");
      },
    ],
    [
      "review",
      () => {
        filters.setTaskFilter("workbench.needsReview");
        navigate("tasks");
      },
    ],
    ["dismiss-intro", introduction.dismiss],
    ["files", () => shell.openFiles()],
    [
      "pin",
      ({ dataset }) => {
        if (!dataset.projectId) return;
        sessions.toggleProjectPinned("project:" + dataset.projectId);
        refresh();
      },
    ],
  ]);

  async function activate(event: MouseEvent) {
    if (event.defaultPrevented || !(event.target instanceof Element)) return;
    const element = closestElement("[data-wb]", event.target);
    const anchor = closestElement("a[href]", event.target);
    const command = element?.dataset.wb;
    if (anchor instanceof HTMLAnchorElement && (!element || command === "route")) {
      const path = workbenchLinkPath(anchor, event);
      if (!path) return;
      event.preventDefault();
      if (dialogs.open) dialogs.close();
      navigate(path);
      return;
    }
    if (!element || !command) return;
    if (dialogs.open && command !== "close") dialogs.close();
    await commands.get(command)?.(element);
  }

  document.addEventListener("click", (event) => {
    void activate(event).catch(dialogs.showActionError);
  });
  document.addEventListener("input", ({ target }) => {
    if (!(target instanceof HTMLInputElement)) return;
    if (target.id === "projectSessionSearch") filters.searchProjectSessions(target.value);
    if (target.id === "wbTaskSearch") filters.setTaskQuery(target.value);
  });
  document.addEventListener("change", ({ target }) => {
    if (!(target instanceof HTMLSelectElement)) return;
    if (target.id === "projectCreationCategory") {
      const path = target.selectedOptions[0]?.dataset.route;
      if (path) {
        // Release the native picker before rendering the destination view.
        target.blur();
        navigate(path);
      }
    }
    if (target.id === "projectSessionDirectory") filters.filterProjectDirectory(target.value);
    if (target.id === "wbTaskFilter") {
      filters.setTaskFilter(target.value);
      filters.renderTaskResults();
    }
  });
  window.addEventListener("popstate", () => {
    navigate(location.pathname + location.search + location.hash, { replace: true });
  });
  return function keyboard(event: KeyboardEvent) {
    if ((!event.metaKey && !event.ctrlKey) || event.key.toLowerCase() !== "k") return false;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (event.shiftKey) routes.startNewTask();
    else dialogs.openSearch();
    return true;
  };
}
