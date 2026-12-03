import { harnessId } from "../../shared/engine/session-reference.js";
import type { MessageId, Translate } from "../../shared/i18n/messages.js";
import { closestElement, findElement } from "../core/dom.js";
import { localizeAttribute, localizeText } from "../i18n/index.js";
import { createAnchoredMenu } from "../ui/anchored-menu.js";
import type { SidebarSession } from "./contracts.js";

export function workbenchSessionOptions(id: string) {
  return `#workbenchView [data-wb="session-options"][data-id="${CSS.escape(id)}"]`;
}

function makeMenu(t: Translate, label: MessageId) {
  const menu = document.createElement("div");
  menu.className = "sidebar-project-menu";
  menu.setAttribute("role", "menu");
  localizeAttribute(menu, "aria-label", label, undefined, t);
  return menu;
}

function appendAction(menu: HTMLElement, t: Translate, label: MessageId, run: () => unknown) {
  const action = document.createElement("button");
  action.type = "button";
  action.setAttribute("role", "menuitem");
  localizeText(action, label, undefined, t);
  action.onclick = () => {
    void run();
  };
  menu.append(action);
}

interface SidebarMenuOptions {
  t: Translate;
  projectPinned(key: string): boolean;
  sessionPinned(id: string): boolean;
  createProjectSession(key: string): void;
  setProjectPin(key: string, pinned: boolean): void;
  toggleSessionPin(id: string): void;
  hideProject?(key: string): Promise<void>;
  forkSession(thread: SidebarSession): void;
  associateProject?: { run(id: string): unknown; assigned(id: string): boolean };
  deleteSession(thread: SidebarSession, trigger: HTMLElement): Promise<void>;
}

export function createSidebarMenus(options: SidebarMenuOptions) {
  let active: { menu: HTMLElement; trigger: HTMLElement | null; selector: string } | null = null;
  const popup = createAnchoredMenu({
    onClose: () => {
      active?.menu.remove();
      active = null;
    },
  });
  const { t } = options;
  function show(menu: HTMLElement, trigger: HTMLElement) {
    const project = closestElement(".sidebar-project-group", trigger)?.dataset.project || "";
    const thread = closestElement(".thread-item", trigger)?.dataset.id;
    const selector = trigger.matches('[data-wb="session-options"]')
      ? workbenchSessionOptions(trigger.dataset.id || "")
      : `#threadList [data-project="${CSS.escape(project)}"] ${thread ? `.thread-item[data-id="${CSS.escape(thread)}"] .thread-options` : ".sidebar-project-options"}`;
    active = { menu, trigger, selector };
    popup.toggle(trigger, menu);
  }
  function refresh() {
    if (!active) return;
    const trigger = findElement(active.selector);
    active.trigger = trigger;
    popup.reanchor(trigger);
  }
  function openProject(project: string, trigger: HTMLElement) {
    const wasOpen = active?.trigger === trigger;
    popup.close();
    if (wasOpen) return;
    const menu = makeMenu(t, "sessions.projectOptions");
    appendAction(menu, t, "common.newSession", () => {
      popup.close();
      options.createProjectSession(project);
    });
    const pinned = options.projectPinned(project);
    appendAction(menu, t, pinned ? "common.unpinProject" : "common.pinProject", () => {
      popup.close();
      options.setProjectPin(project, !pinned);
    });
    const hide = options.hideProject;
    if (hide)
      appendAction(menu, t, "sessions.hideProject", () => {
        popup.close();
        return hide(project);
      });
    show(menu, trigger);
  }
  function openSession(thread: SidebarSession, trigger: HTMLElement) {
    const wasOpen = active?.trigger === trigger;
    popup.close();
    if (wasOpen) return;
    const menu = makeMenu(t, "sessions.sessionOptions");
    if (!harnessId(thread.id))
      appendAction(menu, t, "sessions.forkSession", () => {
        popup.close();
        options.forkSession(thread);
      });
    appendAction(menu, t, options.sessionPinned(thread.id) ? "common.unpinSession" : "common.pinSession", () => {
      options.toggleSessionPin(thread.id);
      popup.close();
    });
    const association = options.associateProject;
    if (association)
      appendAction(
        menu,
        t,
        association.assigned(thread.id) ? "projects.openAssignedProject" : "projects.linkSessionToProject",
        () => {
          popup.close();
          void association.run(thread.id);
        },
      );
    appendAction(menu, t, "sessions.deleteSession", () => {
      popup.close();
      return options.deleteSession(thread, trigger);
    });
    show(menu, trigger);
  }
  return { close: popup.close, dispose: popup.dispose, openProject, openSession, refresh };
}
