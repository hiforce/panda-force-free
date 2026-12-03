import { requireElement } from "../core/dom.js";
import { isBotConversationRoute } from "../navigation/workbench-route.js";
import type { WorkbenchRoute } from "../../shared/workbench-routes.js";
import { setMessageHtml } from "../i18n/index.js";

interface ConversationLayoutState {
  projectControl: HTMLElement;
  hidePicker: boolean;
  newSession: boolean;
  dockComposer(): boolean;
}

export function mountConversationLayout() {
  const shell = requireElement(".conversation-shell");
  const viewport = requireElement(".conversation-viewport");
  const dock = requireElement(".composer-dock");
  const picker = requireElement("#conversationProjectPicker");
  const view = document.createElement("section");
  view.id = "workbenchView";
  view.className = "workbench-view";
  view.tabIndex = 0;
  setMessageHtml(
    view,
    '<div id="workbenchHero"></div><div id="workbenchComposerSlot" hidden></div><div id="workbenchContent"></div>',
  );
  shell.prepend(view);
  const slot = requireElement("#workbenchComposerSlot", view);

  function setRoute(route: WorkbenchRoute, routeUrl: URL) {
    document.body.dataset.workbenchPage = route.page;
    document.body.classList.toggle(
      "project-creation-page",
      route.page === "project" && !["sessions", "memory"].includes(routeUrl.searchParams.get("tab") || ""),
    );
    const dockedWorkspace = isBotConversationRoute(routeUrl);
    view.classList.toggle("conversation-workspace-view", dockedWorkspace);
    document.body.classList.toggle("conversation-workspace-layout", dockedWorkspace);
  }

  function sync(
    conversation: boolean,
    { projectControl, hidePicker, newSession, dockComposer }: ConversationLayoutState,
  ) {
    view.hidden = conversation;
    viewport.hidden = !conversation;
    dock.hidden = !conversation;
    picker.hidden = hidePicker || !conversation;
    if (conversation) {
      if (picker.parentNode !== shell) shell.insertBefore(picker, viewport);
      if (newSession) {
        const actions = requireElement(".workspace-context-actions");
        if (projectControl.parentNode !== actions.parentNode) actions.before(projectControl);
      } else if (projectControl.parentNode !== shell) shell.insertBefore(projectControl, picker);
      if (dock.parentNode !== shell && dockComposer()) shell.append(dock);
      return;
    }
    // Native projections may update visibility while this view uses the registered composer.
    for (const item of [projectControl, picker, dock]) if (item.parentNode !== slot) slot.append(item);
  }

  return {
    view,
    content: requireElement("#workbenchContent", view),
    hero: requireElement("#workbenchHero", view),
    setRoute,
    sync,
  };
}
