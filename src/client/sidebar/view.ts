import { codexIcon } from "../core/codex-icons.js";
import { findElement, requireElement } from "../core/dom.js";
import { localizeAttribute, localizeText, messageHtml, setMessageHtml, setOpaqueAttribute } from "../i18n/index.js";
import type { SidebarOptions, SidebarSession } from "./contracts.js";
import type { SidebarSessionGroup } from "./groups.js";

interface SidebarGroupActions {
  openProjectMenu(key: string, trigger: HTMLElement): void;
  expanded(key: string, value: boolean): void;
  renderUnassigned?(host: HTMLElement, threads: readonly SidebarSession[], query: string): void;
  appendRows(host: HTMLElement, threads: readonly SidebarSession[]): void;
  showMore(key: string, limit: number): void;
}

export function createSidebarGroups(
  { t, catalog, display }: Pick<SidebarOptions, "t" | "catalog" | "display">,
  projectName: (key: string) => string,
  actions: SidebarGroupActions,
) {
  return function renderGroup(group: SidebarSessionGroup<SidebarSession>, q: string) {
    const { expanded, visibleThreads, hasMore, limit, pinned, pinnedGroup } = group;
    const section = document.createElement("section");
    section.className = "sidebar-project-group";
    section.dataset.project = group.key;
    section.dataset.pinned = String(pinned);
    const header = document.createElement("div");
    header.className = "sidebar-project-header";
    const heading = document.createElement("button");
    heading.type = "button";
    heading.className = "sidebar-project-row";
    heading.setAttribute("aria-expanded", String(expanded));
    setOpaqueAttribute(
      heading,
      "title",
      pinnedGroup
        ? t("sessions.pinned")
        : catalog
          ? projectName(group.key)
          : group.key === "__tasks__"
            ? t("common.tasks")
            : display.shortPath(group.key),
    );
    setMessageHtml(
      heading,
      `${codexIcon(pinnedGroup ? "arrowUp" : group.key === "__tasks__" ? "messageSquare" : "folderOpen")}<span ${catalog && group.key.startsWith("project:") ? "data-i18n-ignore" : ""}>${pinnedGroup ? messageHtml("sessions.pinned", undefined, t) : group.key === "__tasks__" ? messageHtml(catalog ? "sessions.unassignedSessions" : "common.sessions", undefined, t) : display.escapeHtml(projectName(group.key))}</span>${codexIcon("chevronRight", "sidebar-project-chevron")}`,
    );
    header.append(heading);
    if (group.key !== "__tasks__" && !pinnedGroup) {
      const options = document.createElement("button");
      options.type = "button";
      options.className = "sidebar-project-options";
      localizeAttribute(options, "title", "sessions.projectOptions", undefined, t);
      localizeAttribute(options, "aria-label", "sessions.projectOptionsForName", { name: projectName(group.key) }, t);
      options.setAttribute("aria-haspopup", "menu");
      options.setAttribute("aria-expanded", "false");
      setMessageHtml(options, codexIcon("ellipsis"));
      options.onclick = () => actions.openProjectMenu(group.key, options);
      header.append(options);
    }
    section.append(header);
    const threads = document.createElement("div");
    threads.className = "sidebar-project-threads" + (expanded ? " expanded" : "");
    threads.setAttribute("aria-hidden", String(!expanded));
    threads.inert = !expanded;
    threads.style.setProperty("--sidebar-thread-count", String(visibleThreads.length + (hasMore ? 1 : 0)));
    heading.onclick = () => {
      const next = heading.getAttribute("aria-expanded") !== "true";
      actions.expanded(group.key, next);
      heading.setAttribute("aria-expanded", String(next));
      threads.setAttribute("aria-hidden", String(!next));
      threads.inert = !next;
      threads.classList.toggle("expanded", next);
    };
    if (actions.renderUnassigned && group.key === "__tasks__") {
      threads.classList.add("sidebar-unassigned-browser");
      actions.renderUnassigned(threads, group.threads, q);
    } else actions.appendRows(threads, visibleThreads);
    if (pinnedGroup && !visibleThreads.length) {
      const empty = document.createElement("div");
      empty.className = "sidebar-pinned-empty";
      localizeText(empty, "sessions.noPinnedSessions", undefined, t);
      threads.append(empty);
    }
    if (hasMore) {
      const more = document.createElement("button");
      more.type = "button";
      more.className = "sidebar-sessions-more";
      localizeText(more, "sessions.showMoreSessions", undefined, t);
      more.onclick = () => {
        actions.showMore(group.key, limit);
        findElement(
          `[data-project="${CSS.escape(group.key)}"] .sidebar-sessions-more`,
          requireElement("#threadList"),
        )?.focus();
      };
      threads.append(more);
    }
    section.append(threads);
    return section;
  };
}
