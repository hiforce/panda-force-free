import { escapeHtml as escape } from "../../shared/html.js";
import type { WorkbenchSurfaces } from "../contracts/workbench.js";
import { findElement, findElements, requireElement } from "../core/dom.js";
import { messageAttributes, messageHtml, setMessageHtml } from "../i18n/index.js";
import type { ProductProject } from "../../shared/data-contracts.js";
import type { SessionSummary } from "../../shared/engine/types.js";
import type { MessageId, Translate } from "../../shared/i18n/messages.js";

const pages = ["workspace", "bots", "tasks", "create", "projects", "skills", "publish", "settings"] as const;

export interface WorkbenchSearchSources {
  t: Translate;
  labels: Readonly<Record<(typeof pages)[number], MessageId>>;
  allProjects(): Pick<ProductProject, "id" | "name" | "code">[];
  visibleThreads(): readonly Pick<SessionSummary, "id" | "name" | "preview">[];
  mountContentSearch: WorkbenchSurfaces["mountContentSearch"];
}

/** Owns command results, keyboard navigation and the currently mounted content search. */
export function createWorkbenchSearch({
  t,
  dialog,
  labels,
  allProjects,
  visibleThreads,
  mountContentSearch,
  show,
}: WorkbenchSearchSources & { dialog: HTMLDialogElement; show(title: MessageId, body: string): void }) {
  let content: ReturnType<WorkbenchSearchSources["mountContentSearch"]> | null = null;
  function close() {
    content?.close();
    content = null;
  }
  function commandResults(value = "") {
    const q = value.toLocaleLowerCase();
    const list = [
      ...pages.map((page) => ({
        label: t(labels[page]),
        action: "route",
        attrs: `data-route="${page}"`,
      })),
      ...visibleThreads()
        .slice(0, 1000)
        .map((x) => ({
          label: x.name || x.preview || t("workbench.untitledSession"),
          action: "task",
          attrs: `data-id="${escape(x.id)}"`,
        })),
      ...allProjects().map((p) => ({
        label: p.name + " · " + p.code,
        action: "project",
        attrs: `data-project-id="${escape(p.id)}"`,
      })),
    ]
      .filter((x) => x.label.toLocaleLowerCase().includes(q))
      .slice(0, 30);
    setMessageHtml(
      requireElement("#wbCommandResults", dialog),
      list.length
        ? list
            .map(
              (x) =>
                `<button type="button" data-i18n-ignore data-wb="${x.action}" ${x.attrs}>${escape(x.label)}</button>`,
            )
            .join("")
        : `<p>${messageHtml("common.noResultsFound", undefined, t)}</p>`,
    );
  }
  function open() {
    show(
      "search.title",
      `<nav class="resource-type-tabs" aria-label="${escape(t("search.searchType"))}"><button type="button" data-search-tab="commands" aria-pressed="true">${messageHtml("search.commands", undefined, t)}</button><button type="button" data-search-tab="content" aria-pressed="false">${messageHtml("search.content", undefined, t)}</button></nav><div data-search-commands><p class="wb-keyboard-tip">${messageHtml("workbench.ctrlCmdKSearchesCtrlCmdShiftKCreatesA", undefined, t)}</p><input id="wbCommandQuery" type="search" autocomplete="off" ${messageAttributes("aria-label", "common.searchAnything", undefined, t)}><div id="wbCommandResults"></div></div><div class="wb-form" data-search-content hidden></div>`,
    );
    commandResults();
    for (const button of findElements("button[data-search-tab]", dialog))
      button.onclick = () => {
        const isContent = button.dataset.searchTab === "content";
        close();
        requireElement("[data-search-commands]", dialog).hidden = isContent;
        const pane = requireElement("[data-search-content]", dialog);
        pane.hidden = !isContent;
        for (const tab of findElements("button[data-search-tab]", dialog))
          tab.setAttribute("aria-pressed", String(tab === button));
        if (isContent) content = mountContentSearch(pane, allProjects());
        else requireElement("#wbCommandQuery", dialog).focus();
      };
    const input = requireElement("#wbCommandQuery", dialog);
    input.oninput = () => commandResults(input.value);
    input.onkeydown = (e) => {
      if (e.key === "ArrowDown" || e.key === "Enter") {
        const first = findElement("#wbCommandResults button", dialog);
        if (first) {
          e.preventDefault();
          if (e.key === "Enter") first.click();
          else first.focus();
        }
      }
    };
    input.focus();
  }

  dialog.addEventListener("keydown", (event) => {
    if (event.defaultPrevented || (event.key !== "ArrowDown" && event.key !== "ArrowUp")) return;
    const buttons = findElements("#wbCommandResults button", dialog);
    const index = buttons.findIndex((button) => button === document.activeElement);
    if (index < 0) return;
    event.preventDefault();
    if (event.key === "ArrowUp" && index === 0) requireElement("#wbCommandQuery", dialog).focus();
    else buttons[(index + (event.key === "ArrowDown" ? 1 : -1) + buttons.length) % buttons.length]?.focus();
  });

  return { open, close };
}
