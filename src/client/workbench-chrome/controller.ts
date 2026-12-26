import { listen, onRelease } from "../core/view-life.js";
import type { ChromeMenu, WorkbenchChromeOptions } from "../contracts/workbench-chrome.js";
import { closestElement, findElement, findElements, requireElement } from "../core/dom.js";
import { applyThemePreference } from "../core/theme.js";
import { localizeAttribute, setMessageHtml } from "../i18n/index.js";
import { createWorkbenchLayout } from "./layout.js";
import { createSidebarResize } from "./sidebar-resize.js";
import { chromeIcon, createChromeView, renderChromeMenu } from "./view.js";

const MENUS = new Set<string>(["language", "appearance", "layout", "preferences", "profile"]);

function isChromeMenu(menu: string | undefined): menu is ChromeMenu {
  return menu !== undefined && MENUS.has(menu);
}

async function requestSignOut() {
  const request: { pending?: PromiseLike<unknown> } = {};
  document.dispatchEvent(
    new CustomEvent("panda-force:sign-out", {
      detail: {
        waitUntil(promise: PromiseLike<unknown>) {
          request.pending = promise;
        },
      },
    }),
  );
  if (!request.pending) throw new Error("Sign-out handler is unavailable");
  await request.pending;
}

/** Global preferences operate on existing feature owners, never on session state. */
export function createWorkbenchChrome(options: WorkbenchChromeOptions) {
  const { t, i18n } = options;
  const { toolbar, dialog } = createChromeView(t);
  const layout = createWorkbenchLayout(options);
  const sidebar = createSidebarResize(t);
  requireElement(".top-actions").append(toolbar);
  const exitFocus = requireElement("#workbenchExitFocus");
  const mobile = matchMedia("(max-width: 767px)");
  let menu: ChromeMenu | "" = "",
    generation = 0,
    bound = false;
  let logoutState: "idle" | "pending" | "failed" = "idle";
  let trigger: HTMLElement | null = null;
  function position() {
    if (!dialog.open || mobile.matches || !trigger) return;
    const rect = trigger.getBoundingClientRect();
    dialog.style.left = `${Math.max(12, Math.min(rect.right - dialog.offsetWidth, innerWidth - dialog.offsetWidth - 12))}px`;
    dialog.style.top = `${rect.bottom + 12}px`;
  }
  function render() {
    if (!menu) return;
    setMessageHtml(dialog, renderChromeMenu(menu, { t, i18n, layout, mobile: mobile.matches, logoutState, options }));
    position();
  }
  function close(restore = true) {
    generation++;
    menu = "";
    if (dialog.open) dialog.close();
    trigger?.setAttribute("aria-expanded", "false");
    if (restore && trigger?.isConnected) trigger.focus({ preventScroll: true });
  }
  function open(next: string | undefined, anchor = trigger) {
    if (!isChromeMenu(next)) return;
    generation++;
    trigger?.setAttribute("aria-expanded", "false");
    trigger = anchor;
    menu = next;
    render();
    if (!dialog.open) {
      if (mobile.matches) dialog.showModal();
      else dialog.show();
    }
    trigger?.setAttribute("aria-expanded", "true");
    position();
    (findElement('button[aria-pressed="true"]', dialog) || requireElement("h2", dialog)).focus({ preventScroll: true });
  }
  function refresh() {
    exitFocus.hidden = !layout.isFocused();
    const full = requireElement('[data-chrome-menu="fullscreen"]', toolbar);
    full.hidden = !document.fullscreenEnabled;
    const key = document.fullscreenElement ? "shell.exitFullscreen" : "shell.fullscreen";
    localizeAttribute(full, "aria-label", key);
    localizeAttribute(full, "title", key);
    setMessageHtml(full, chromeIcon(document.fullscreenElement ? "exitFullscreen" : "fullscreen"));
    // Never replace an open menu during unrelated background session refreshes.
  }
  async function fullscreen() {
    close(false);
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else await document.documentElement.requestFullscreen();
    } catch {
      options.onError(t("shell.fullscreenUnavailable"));
    }
    refresh();
  }
  async function selectLocale(value: string, button: HTMLButtonElement) {
    const request = ++generation;
    button.disabled = true;
    try {
      const selected = await i18n.setPreference(value);
      if (generation !== request) return;
      if (selected) close();
      else render();
    } catch {
      if (generation !== request) return;
      options.onError(t("shell.languageFailed"));
      render();
    }
  }
  async function signOut() {
    if (logoutState === "pending") return;
    logoutState = "pending";
    render();
    requireElement("h2", dialog).focus({ preventScroll: true });
    try {
      await requestSignOut();
    } catch {
      logoutState = "failed";
      if (menu === "profile") {
        render();
        requireElement('[data-chrome-action="logout"]', dialog).focus({ preventScroll: true });
      }
    }
  }
  async function action(event: MouseEvent) {
    const button = closestElement("button[data-chrome-action]", event.target);
    if (!button) return;
    const { chromeAction: kind, value = "" } = button.dataset;
    switch (kind) {
      case "menu":
        open(value);
        break;
      case "close":
        close();
        break;
      case "locale":
        await selectLocale(value, button);
        break;
      case "theme":
        applyThemePreference(value);
        close();
        break;
      case "width":
        layout.setWidth(value);
        close();
        break;
      case "panel":
        close(false);
        if (value === "navigation") layout.setPanel(value, !options.readSidebar());
        else if (value === "details") layout.setPanel(value, !options.readDetails());
        refresh();
        break;
      case "focus":
        close(false);
        layout.setFocus(!layout.isFocused());
        refresh();
        if (!exitFocus.hidden) exitFocus.focus();
        break;
      case "restore":
        sidebar.reset();
        close();
        layout.setFocus(false);
        layout.setWidth("comfortable");
        layout.setPanel("navigation", !mobile.matches);
        if (options.hasSession()) layout.setPanel("details", matchMedia("(min-width:1081px)").matches);
        refresh();
        break;
      case "fullscreen":
        await fullscreen();
        break;
      case "settings":
        close(false);
        options.openSettings(value);
        break;
      case "logout":
        await signOut();
        break;
    }
  }
  function toggleMenu(next: string | undefined, button: HTMLElement) {
    if (next === "search") {
      close(false);
      options.openSearch();
    } else if (next === "fullscreen") void fullscreen();
    else if (menu === next) close();
    else open(next, button);
  }
  function bind() {
    if (bound) return;
    bound = true;
    sidebar.bind();
    bindMenuSurface({ toolbar, dialog }, { toggleMenu, action, close, isOpen: () => Boolean(menu) });
    listen(document, "fullscreenchange", refresh);
    listen(window, "resize", position);
    listen(window, "panda-force:layout-changed", position);
    listen(window, "panda-force:appearance-changed", refresh);
    listen(window, "panda-force:document-focus-changed", (event) => {
      if (event instanceof CustomEvent) layout.setDocumentFocus(event.detail === true);
    });
    listen(mobile, "change", () => {
      close(false);
      layout.reconcileViewport();
      refresh();
    });
    onRelease(
      i18n.subscribe(() => {
        refresh();
        render();
      }),
    );
    exitFocus.onclick = () => {
      layout.setFocus(false);
      refresh();
    };
    // The document workspace can mount before chrome listeners during a cold start.
    layout.setDocumentFocus(document.body.dataset.documentNavigationFocus === "true");
    refresh();
  }
  return { bind, refresh };
}

function bindMenuSurface(
  { toolbar, dialog }: { toolbar: HTMLElement; dialog: HTMLDialogElement },
  {
    toggleMenu,
    action,
    close,
    isOpen,
  }: {
    toggleMenu(next: string | undefined, anchor: HTMLElement): void;
    action(event: MouseEvent): Promise<void>;
    close(restore?: boolean): void;
    isOpen(): boolean;
  },
) {
  function outside(event: Event) {
    if (!isOpen() || !(event.target instanceof Node) || dialog.contains(event.target) || toolbar.contains(event.target))
      return;
    close(false);
  }
  function keydown(event: KeyboardEvent) {
    if (!isOpen()) return;
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopImmediatePropagation();
      close();
    } else if (
      event.target instanceof Node &&
      dialog.contains(event.target) &&
      ["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)
    ) {
      event.preventDefault();
      const buttons = findElements("button:not(:disabled)", dialog);
      const index = buttons.findIndex((button) => button === document.activeElement);
      const next =
        event.key === "Home"
          ? 0
          : event.key === "End"
            ? buttons.length - 1
            : (index + (event.key === "ArrowDown" ? 1 : -1) + buttons.length) % buttons.length;
      buttons[next]?.focus();
    }
  }
  toolbar.addEventListener("click", (event) => {
    const button = closestElement("[data-chrome-menu]", event.target);
    if (!button) return;
    toggleMenu(button.dataset.chromeMenu, button);
  });
  dialog.addEventListener("click", (event) => {
    if (event.target === dialog) {
      const rect = dialog.getBoundingClientRect();
      if (
        event.clientX < rect.left ||
        event.clientX > rect.right ||
        event.clientY < rect.top ||
        event.clientY > rect.bottom
      )
        close();
    } else void action(event);
  });
  dialog.addEventListener("cancel", (event) => {
    event.preventDefault();
    close();
  });
  document.addEventListener("pointerdown", outside, true);
  document.addEventListener("focusin", outside);
  document.addEventListener("keydown", keydown, true);
}
