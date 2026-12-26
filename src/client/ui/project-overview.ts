import { messageHtml, messageAttributes } from "../i18n/index.js";
import type { Translate } from "../../shared/i18n/messages.js";
import { escapeHtml as e } from "../../shared/html.js";
import { codexIcon } from "../core/codex-icons.js";
import { projectCreationPath } from "../../shared/project-creation-route.js";

type ProjectHeading = { name: string; canManageMembers?: boolean };

type Section = "content" | "documents" | "sessions" | "code" | "memory" | "publish";

function memberAccount() {
  return (
    (globalThis as typeof globalThis & { __pandaForceIdentity?: { role?: string } }).__pandaForceIdentity?.role ===
    "member"
  );
}

export function projectOverviewHeading(
  t: Translate,
  scope: string,
  project?: ProjectHeading,
  actions = "",
  active: Section = "content",
) {
  const name = project?.name || t("common.project");
  const base = projectCreationPath(scope);
  const tabs = [
    ["content", "creative.create", base],
    ["sessions", "common.sessions", base + "&tab=sessions"],
    ["memory", "projects.memory", base + "&tab=memory"],
    ["code", "connectors.projectCodeTab", base + "&tab=code"],
    ["publish", "creative.publish", "/publish?project=" + encodeURIComponent(scope)],
  ] as const;
  return `<header class="project-overview-heading">
    <div class="project-overview-identity">
      <nav class="project-breadcrumb" ${messageAttributes("aria-label", "projects.breadcrumb", {}, t)}><a class="icon-button" href="/projects" ${messageAttributes("aria-label", "common.projects", {}, t)} ${messageAttributes("title", "common.projects", {}, t)}>${codexIcon("arrowLeft")}<span class="sr-only">${messageHtml("common.projects", {}, t)}</span></a></nav>
      <details class="project-name-disclosure">
        <summary><h1 data-creative-heading data-project-breadcrumb-current data-i18n-ignore title="${e(name)}">${e(name)}</h1></summary>
        <p class="project-full-name" data-project-full-name data-i18n-ignore>${e(name)}</p>
      </details>
    </div>
    <nav class="resource-project-tabs" ${messageAttributes("aria-label", "projects.projectSections", {}, t)}>${tabs
      .filter(
        ([key]) =>
          (key !== "sessions" || !memberAccount()) && (key !== "code" || (!memberAccount() && scope !== "personal")),
      )
      .map(([key, label, path]) =>
        key === "content" && active === "documents"
          ? `<a class="active" href="${path}" aria-current="page">${messageHtml(label, {}, t)}</a>`
          : key === active
            ? `<span class="active" aria-current="page">${messageHtml(label, {}, t)}</span>`
            : `<a href="${path}">${messageHtml(label, {}, t)}</a>`,
      )
      .join("")}</nav>
    <button type="button" class="icon-button project-overview-settings" data-wb="project-edit" ${memberAccount() && !project?.canManageMembers ? "hidden" : ""} data-project-id="${e(scope)}" ${messageAttributes("aria-label", "common.editProject", {}, t)}>${codexIcon("settings")}</button>
  </header>${actions}`;
}

export function updateProjectHeading(host: HTMLElement, project: ProjectHeading) {
  const { name } = project;
  const edit = host.querySelector<HTMLButtonElement>('[data-wb="project-edit"]');
  if (edit) edit.hidden = memberAccount() && !project.canManageMembers;
  const heading = host.querySelector<HTMLElement>("[data-creative-heading]");
  const fullName = host.querySelector("[data-project-full-name]");
  if (heading) {
    heading.textContent = name;
    heading.title = name;
  }
  if (fullName) fullName.textContent = name;
}

export function projectLoadingView(t: Translate, scope: string, project?: ProjectHeading, active: Section = "content") {
  return `<section class="project-overview" aria-busy="true">${projectOverviewHeading(t, scope, project, "", active)}<div class="project-overview-loading"><p role="status" data-content-workspace-status>${messageHtml("documents.loading", {}, t)}</p><div class="project-overview-placeholders" aria-hidden="true"><span></span><span></span><span></span></div></div></section>`;
}
