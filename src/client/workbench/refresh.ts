import { threadLastActivityAt } from "../../shared/engine/session-activity.js";
import type { WorkbenchOptions, WorkbenchSurfaces } from "../contracts/workbench.js";
import type { createWorkbenchRouting } from "./routing.js";
import type { createWorkbenchProjectContext } from "./project-context.js";

interface WorkbenchRefreshOptions extends Pick<WorkbenchOptions, "state" | "catalog" | "sessions"> {
  routeOwner: ReturnType<typeof createWorkbenchRouting>;
  render(): void;
  locale(): string;
  sessionProject: ReturnType<typeof createWorkbenchProjectContext>["sessionProject"];
  status: Parameters<WorkbenchSurfaces["conversation"]>[0]["status"];
  creation: { active(): boolean; update(): void };
}

export function createWorkbenchRefresh({
  state,
  catalog,
  sessions,
  routeOwner,
  render,
  locale,
  sessionProject,
  status,
  creation,
}: WorkbenchRefreshOptions) {
  let signature = "";
  let scheduled = false;
  function refresh() {
    if (scheduled) return;
    scheduled = true;
    queueMicrotask(() => {
      scheduled = false;
      if (creation.active()) creation.update();
      // A slower cached/history read may recover after an earlier startup read was superseded.
      if (routeOwner.clearRecoveredSession()) signature = "";
      if (state.active && ["workspace", "new"].includes(routeOwner.route.page))
        routeOwner.threadOpened(state.active.id);
      routeOwner.loadRouteTask();
      const { route, url: routeUrl } = routeOwner;
      const showsSessionList =
        route.page === "tasks" || (route.page === "project" && routeUrl.searchParams.get("tab") === "sessions");
      const next = JSON.stringify([
        route,
        state.connected,
        showsSessionList
          ? [
              locale(),
              Math.floor(Date.now() / 60_000),
              state.threads.map((x) => [
                x.id,
                x.name,
                x.preview,
                x.cwd,
                x.status,
                x.turns?.at(-1)?.status,
                status(x),
                threadLastActivityAt(x),
                x.threadSettings?.model || x.model,
              ]),
            ]
          : null,
        [catalog.revision, sessionProject()],
        route.page === "projects"
          ? catalog.projects().map((project) => [project.id, sessions.isProjectPinned("project:" + project.id)])
          : null,
        state.newSessionProjectId,
        state.workspaceContext?.cwd,
      ]);
      if (next !== signature) {
        signature = next;
        render();
      }
    });
  }
  return {
    refresh,
    invalidate() {
      signature = "";
    },
  };
}
