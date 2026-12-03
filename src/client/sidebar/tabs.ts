import type { Translate } from "../../shared/i18n/messages.js";
import { closestElement, requireElement } from "../core/dom.js";
import { messageAttributes, messageHtml, setMessageHtml } from "../i18n/index.js";

type BrowserView = "recent" | "folders";

export function renderSidebarBrowserTabs(
  host: HTMLElement,
  view: BrowserView,
  t: Translate,
  selectView: (view: BrowserView) => void,
  content: (body: HTMLElement) => void,
) {
  const focused = host.contains(document.activeElement) ? document.activeElement : null;
  const folder = closestElement("[data-session-directory]", focused);
  const tab = closestElement("[data-session-browse-view]", focused);
  const row = closestElement(".thread-item[data-id]", focused);
  const focusSelector = folder
    ? `[data-session-directory="${CSS.escape(folder.dataset.sessionDirectory || "")}"]`
    : tab
      ? `[data-session-browse-view="${CSS.escape(tab.dataset.sessionBrowseView || "")}"]`
      : row
        ? `.thread-item[data-id="${CSS.escape(row.dataset.id || "")}"]${closestElement(".thread-options", focused) ? " .thread-options" : ""}`
        : "";
  setMessageHtml(
    host,
    `<div class="sidebar-session-tabs" role="tablist" ${messageAttributes("aria-label", "sessions.browseSessions", undefined, t)}><button type="button" role="tab" id="sidebarRecentTab" data-session-browse-view="recent" aria-controls="sidebarSessionPanel" tabindex="${view === "recent" ? 0 : -1}" aria-selected="${view === "recent"}">${messageHtml("sessions.recentTab", undefined, t)} <span class="sidebar-session-recent-count">10</span></button><button type="button" role="tab" id="sidebarFoldersTab" data-session-browse-view="folders" aria-controls="sidebarSessionPanel" tabindex="${view === "folders" ? 0 : -1}" aria-selected="${view === "folders"}" ${messageAttributes("title", "sessions.browseByFolder", undefined, t)}>${messageHtml("sessions.foldersTab", undefined, t)}</button></div><div class="sidebar-session-browser-body" id="sidebarSessionPanel" role="tabpanel" aria-labelledby="${view === "recent" ? "sidebarRecentTab" : "sidebarFoldersTab"}"></div>`,
  );
  const body = requireElement(".sidebar-session-browser-body", host);
  content(body);
  host.onclick = (event) => {
    const button = closestElement("[data-session-browse-view]", event.target);
    if (button?.dataset.sessionBrowseView === "recent" || button?.dataset.sessionBrowseView === "folders")
      selectView(button.dataset.sessionBrowseView);
  };
  host.onkeydown = (event) => {
    if (
      !closestElement("[data-session-browse-view]", event.target) ||
      !["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)
    )
      return;
    event.preventDefault();
    event.stopPropagation();
    selectView(
      event.key === "Home" ? "recent" : event.key === "End" ? "folders" : view === "recent" ? "folders" : "recent",
    );
  };
  if (focusSelector) host.querySelector<HTMLElement>(focusSelector)?.focus({ preventScroll: true });
}
