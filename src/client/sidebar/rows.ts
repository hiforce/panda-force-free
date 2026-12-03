import { closestElement } from "../core/dom.js";
import { codexIcon } from "../core/codex-icons.js";
import { localizeAttribute, setMessageHtml, setOpaqueAttribute, setOpaqueText } from "../i18n/index.js";
import type { SidebarOptions, SidebarSession } from "./contracts.js";

export function createSidebarRows(
  { state, display, t, layout, navigation }: Pick<SidebarOptions, "state" | "display" | "t" | "layout" | "navigation">,
  openMenu: (thread: SidebarSession, trigger: HTMLElement) => void,
) {
  return function appendRows(threads: HTMLElement, visibleThreads: readonly SidebarSession[]) {
    for (const thread of visibleThreads) {
      const row = document.createElement("div");
      row.className = "thread-item" + (state.active?.id === thread.id ? " active" : "");
      row.dataset.id = thread.id;
      setOpaqueAttribute(
        row,
        "title",
        [display.titleOf(thread), display.shortPath(thread.cwd)].filter(Boolean).join(" — "),
      );
      row.setAttribute("role", "button");
      row.tabIndex = 0;
      const name = document.createElement("span");
      name.className = "thread-name";
      setOpaqueText(name, display.titleOf(thread));
      const meta = document.createElement("span");
      meta.className = "thread-meta";
      const spinner = document.createElement("span");
      spinner.className = "thread-running";
      spinner.dataset.i18nUi = "";
      spinner.setAttribute("role", "img");
      const time = document.createElement("time");
      time.dataset.i18nUi = "";
      meta.append(time);
      row.append(spinner);
      display.updateThreadRowMeta(row, thread, meta);
      const options = document.createElement("button");
      options.type = "button";
      options.className = "thread-options";
      localizeAttribute(options, "title", "sessions.sessionOptions", undefined, t);
      localizeAttribute(
        options,
        "aria-label",
        "sessions.sessionOptionsForTitle",
        { title: display.titleOf(thread) },
        t,
      );
      options.setAttribute("aria-haspopup", "menu");
      options.setAttribute("aria-expanded", "false");
      setMessageHtml(options, codexIcon("ellipsis"));
      options.onclick = (event) => {
        event.stopPropagation();
        openMenu(thread, options);
      };
      row.append(name, meta, options);
      const open = () => {
        if (layout.mobileSidebarEnabled()) layout.setSidebarOpen(false);
        void navigation.openThread(thread.id);
      };
      row.onclick = (event) => {
        if (closestElement(".thread-options", event.target)) return;
        open();
      };
      row.onkeydown = (event) => {
        if (closestElement(".thread-options", event.target)) return;
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          open();
        }
      };
      threads.append(row);
    }
  };
}
