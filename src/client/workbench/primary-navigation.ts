import type { MessageId, Translate } from "../../shared/i18n/messages.js";
import type { WorkbenchRoute } from "../navigation/workbench-route.js";
import { codexIcon } from "../core/codex-icons.js";
import { requireElement } from "../core/dom.js";
import { localizeAttribute, messageHtml, setMessageHtml } from "../i18n/index.js";

const entries = {
  workspace: ["common.workspace", "monitor"],
  bots: ["cli.botWorkspace", "bot"],
  tasks: ["common.sessions", "list"],
  create: ["creative.create", "pencil"],
  projects: ["common.projects", "folderOpen"],
  skills: ["creative.skills", "layout"],
  publish: ["creative.publish", "send"],
} as const;
type Entry = keyof typeof entries;
const desktop: Entry[] = ["workspace", "bots", "tasks", "create", "projects", "skills", "publish"];
const mobile: Entry[] = ["create", "tasks", "projects", "skills", "publish"];
const memberEntries = new Set<Entry>(["create", "projects", "skills"]);

function selectedPage(route: WorkbenchRoute): WorkbenchRoute["page"] {
  if (route.page === "documents" && route.projectId === "personal") return "create";
  if (["project", "documents", "memory-source"].includes(route.page) || (route.page === "publish" && route.projectId))
    return "projects";
  if (route.page === "creation") return "create";
  return route.page === "task" ? "tasks" : route.page;
}

export function mountPrimaryNavigation(
  t: Translate,
  restricted: () => boolean,
  bots: { mount(host: HTMLElement | null, path: string): void },
  tools: { nav: HTMLElement; render(id: string): void },
) {
  const navigation = document.createElement("nav");
  navigation.className = "workbench-navigation workbench-primary-navigation";
  localizeAttribute(navigation, "aria-label", "workbench.workspaceNavigation", undefined, t);
  requireElement(".sidebar-top").append(navigation, tools.nav);
  const bottom = document.createElement("nav");
  bottom.className = "workbench-mobile-nav";
  localizeAttribute(bottom, "aria-label", "workbench.workspaceNavigation", undefined, t);
  requireElement("#app").insertBefore(bottom, requireElement(".workspace-attribution"));

  return function render(route: WorkbenchRoute) {
    const allowed = restricted() ? (entry: Entry) => memberEntries.has(entry) : () => true;
    const page = selectedPage(route);
    const menu = desktop
      .filter(allowed)
      .map((key) => {
        const [label, icon] = entries[key];
        const active = page === key && !(key === "bots" && /^[a-f0-9-]{36}$/.test(route.id));
        return `<button type="button" data-wb="route" data-route="${key}" class="${active ? "active" : ""}" ${active ? 'aria-current="page"' : ""}><span class="icon-slot">${codexIcon(icon)}</span><span>${messageHtml(label, undefined, t)}</span></button>${key === "bots" ? "<div data-bot-shortcuts></div>" : ""}`;
      })
      .join("");
    if (navigation.dataset.botMenu !== menu) {
      setMessageHtml(navigation, menu);
      navigation.dataset.botMenu = menu;
    }
    bots.mount(navigation.querySelector("[data-bot-shortcuts]"), location.pathname);
    tools.render(route.page === "tools" ? route.id : "");
    setMessageHtml(
      bottom,
      mobile
        .filter(allowed)
        .map((key) => {
          const [label, icon] = entries[key];
          return `<button type="button" data-wb="route" data-route="${key}" class="${page === key ? "active" : ""}"><span class="icon-slot" aria-hidden="true">${codexIcon(icon)}</span>${messageHtml(label, undefined, t)}</button>`;
        })
        .join(""),
    );
  };
}

export const workbenchPageLabels = {
  workspace: "common.workspace",
  bots: "cli.botWorkspace",
  tasks: "common.sessions",
  projects: "common.projects",
  project: "common.projectDetails",
  deliverables: "common.deliverables",
  connections: "common.connections",
  documents: "documents.title",
  create: "creative.create",
  creation: "creation.details",
  skills: "creative.skills",
  publish: "creative.publish",
  new: "common.newSession",
  task: "common.session",
  "memory-source": "projects.memorySourcePosition",
  settings: "common.settings",
} as const satisfies Record<string, MessageId>;
