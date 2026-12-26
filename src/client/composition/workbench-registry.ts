import { onRelease } from "../core/view-life.js";
import { restoringThread } from "../core/route-demand.js";
import { creationSessionRoute } from "../navigation/creation-session-route.js";
import type { WorkbenchRegistration, WorkbenchSurfaces } from "../contracts/workbench.js";
import type { WorkbenchRoute, WorkbenchView } from "../../shared/workbench-routes.js";

type ShowSurface = (route: WorkbenchRoute, routeUrl: URL, url: URL) => void;

export function registerWorkbenchSurfaces(
  { content, documents, tools, navigation, conversation }: WorkbenchRegistration,
  identity: string | undefined,
): ReturnType<WorkbenchSurfaces["register"]> {
  const { memorySource, projectMemory, projectContent, skills, publish, bots } = navigation;
  const { creationWorkspace, creative, gadgetHome } = conversation;
  let restoring = identity !== "member" && restoringThread();
  let waiting = false;
  const views: Partial<Record<WorkbenchView, { surface: { hide(): void }; show?: ShowSurface }>> = {
    "memory-source": {
      surface: memorySource,
      show: (route, routeUrl) => memorySource.show(content, routeUrl, route.id),
    },
    workspace: {
      surface: gadgetHome,
      show: () => {
        if (restoring && restoringThread()) {
          if (waiting) return;
          waiting = true;
          const finish = () => {
            clearTimeout(timer);
            window.removeEventListener("panda-force:resume-finished", finish);
            restoring = false;
            if (location.pathname === "/") gadgetHome.show(content);
          };
          const timer = setTimeout(finish, 15000);
          window.addEventListener("panda-force:resume-finished", finish);
          onRelease(() => {
            clearTimeout(timer);
            window.removeEventListener("panda-force:resume-finished", finish);
          });
          return;
        }
        restoring = false;
        gadgetHome.show(content);
      },
    },
    creation: { surface: creationWorkspace },
    documents: {
      surface: documents,
      show(route, _routeUrl, url) {
        const embedded = route.page === "project";
        const personal = route.page === "create" || route.projectId === "personal";
        const projectId = embedded ? route.id : personal ? "personal" : route.projectId;
        const documentId = embedded || personal ? url.searchParams.get("document") || "" : route.documentId;
        documents.show(content, projectId, documentId, url.searchParams.get("knowledge") || "", embedded || undefined);
      },
    },
    activity: { surface: creative, show: () => creative.show(content) },
    "project-content": { surface: projectContent, show: (route) => projectContent.show(content, route.id) },
    "project-code": {
      surface: navigation.projectCode,
      show: (route) => navigation.projectCode.show(content, route.id),
    },
    "project-memory": { surface: projectMemory, show: (route) => projectMemory.show(content, route.id) },
    skills: {
      surface: skills,
      show: (route, _routeUrl, url) => skills.show(content, route.id || "all", url.searchParams.get("engine") || ""),
    },
    publish: { surface: publish, show: (route) => publish.show(content, route.id, route.projectId) },
    bots: {
      surface: bots,
      show: (_route, _routeUrl, url) => bots.show(content, { route: url.pathname + url.search, identity }),
    },
    tools: { surface: tools, show: (route, routeUrl) => tools.show(content, route.id, routeUrl) },
  };
  return {
    hideInactive(active) {
      for (const [view, { surface }] of Object.entries(views)) {
        if (view !== active) surface.hide();
      }
    },
    show(active, route, routeUrl, url) {
      const show = views[active]?.show;
      if (!show) return false;
      show(route, routeUrl, url);
      return true;
    },
    scheduleCreation(key) {
      queueMicrotask(() => {
        if (creationSessionRoute()?.key === key) creationWorkspace.show();
      });
    },
  };
}
