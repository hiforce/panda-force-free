import { escapeHtml as escape } from "../../shared/html.js";
import type { MessageId, Translate } from "../../shared/i18n/messages.js";
import type { BusinessProjects } from "../contracts/project-ports.js";
import type { WorkbenchRoutes } from "../contracts/workbench.js";
import { findElement, requireElement } from "../core/dom.js";
import { messageAttributes, messageHtml, setMessageHtml } from "../i18n/index.js";

export function createWorkbenchProjectContext({
  state,
  catalog,
  t,
  button,
  icon,
  startNewTask,
}: {
  state: { readonly active: { readonly id: string } | null; readonly newSessionProjectId: string | null };
  catalog: Pick<BusinessProjects, "projects" | "sessionProject" | "get" | "ready">;
  t: Translate;
  button(label: MessageId, action: string, attrs?: string): string;
  icon(name: "folder" | "chevronDown", className?: string): string;
  startNewTask: WorkbenchRoutes["startNewTask"];
}) {
  const element = document.createElement("div");
  element.id = "businessProjectContext";
  element.className = "business-project-context";
  let contextSignature = "";
  const sessionProject = () => (state.active ? catalog.sessionProject(state.active.id) : null);
  function render(page: string) {
    const projects = catalog.projects();
    const session = sessionProject();
    const selected = session ? session.project?.id || "" : state.newSessionProjectId || "";
    const pending = session?.projectReadMessage;
    const key = JSON.stringify([
      state.active?.id,
      selected,
      pending,
      catalog.ready,
      projects.map((p) => [p.id, p.name, p.code, p.workspace?.path]),
    ]);
    if (key !== contextSignature) {
      contextSignature = key;
      const sessionId = state.active?.id;
      const link = (label: MessageId) => button(label, "session-project", 'data-id="' + escape(sessionId ?? "") + '"');
      const project = catalog.get(selected);
      const names = new Map();
      for (const { name } of projects) names.set(name, (names.get(name) || 0) + 1);
      setMessageHtml(
        element,
        pending
          ? `<span>${messageHtml("common.project", undefined, t)}</span><strong role="status">${messageHtml(pending, undefined, t)}</strong>${pending === "errors.couldNotLoadProjects" ? link("common.retry") : ""}`
          : state.active
            ? `<span>${messageHtml("common.project", undefined, t)}</span><strong data-i18n-ignore>${escape(project?.name || t("common.unassigned"))}</strong>${link(project ? "projects.openAssignedProject" : "projects.linkSessionToProject")}`
            : `<div class="session-project-choice">${icon("folder")}<select id="sessionProjectSelect" ${messageAttributes("aria-label", "common.project", undefined, t)} ${project?.workspace?.path ? 'aria-describedby="sessionProjectFolderHint"' : ""} ${catalog.ready ? "" : "disabled"}><option value="" data-pf-message="common.unassigned">${escape(t("common.unassigned"))}</option>${projects
                .map(
                  (p) =>
                    `<option value="${escape(p.id)}" ${p.id === selected ? "selected" : ""}>${escape(names.get(p.name) > 1 ? p.name + " · " + p.code : p.name)}</option>`,
                )
                .join(
                  "",
                )}</select>${icon("chevronDown", "session-project-chevron")}</div>${project?.workspace?.path ? `<span id="sessionProjectFolderHint" class="sr-only">${messageHtml("projects.workspacePath", undefined, t)} <span data-i18n-ignore>${escape(project.workspace.path)}</span></span>` : ""}`,
      );
      findElement("select", element)?.addEventListener("change", () =>
        startNewTask({
          projectId: requireElement("select", element).value || null,
        }),
      );
    }
    element.hidden = !["new", "task", "settings"].includes(page);
  }
  return { element, render, sessionProject };
}
