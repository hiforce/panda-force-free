import { clearPopoverBounds, popoverViewport, portalPopover, watchPopoverViewport } from "./popover-menu.js";

interface ActiveMenu {
  trigger: HTMLElement;
  menu: HTMLElement;
  restore: () => void;
  anchor: DOMRect | null;
}

function positionAnchoredMenu({ trigger, menu }: ActiveMenu) {
  const { left, top, width, height } = popoverViewport();
  const anchor = trigger.getBoundingClientRect();
  menu.style.width = `${Math.max(0, Math.min(240, width - 16))}px`;
  menu.style.maxHeight = `${Math.max(0, height - 16)}px`;
  const rect = menu.getBoundingClientRect();
  const below = anchor.bottom + 6;
  const y = below + rect.height <= top + height - 8 ? below : anchor.top - rect.height - 6;
  menu.style.left = `${Math.max(left + 8, Math.min(anchor.right - rect.width, left + width - rect.width - 8))}px`;
  menu.style.top = `${Math.max(top + 8, Math.min(y, top + height - rect.height - 8))}px`;
  return anchor;
}

function focusMenuItem(menu: HTMLElement, key: string) {
  const items = [...menu.querySelectorAll<HTMLButtonElement>("button:not(:disabled)")];
  const index = items.findIndex((item) => item === document.activeElement);
  const next =
    key === "Home"
      ? 0
      : key === "End"
        ? items.length - 1
        : (index + (key === "ArrowUp" ? -1 : 1) + items.length) % items.length;
  items[next]?.focus();
}

/** Place action menus outside scrolling cards and preserve their original event handlers. */
export function createAnchoredMenu({ onClose = () => {} }: { onClose?: () => void } = {}) {
  const listeners = new AbortController();
  const options = { signal: listeners.signal };
  let active: ActiveMenu | null = null;
  const close = (restoreFocus = false) => {
    if (!active) return;
    const { trigger, menu, restore } = active;
    active = null;
    menu.hidden = true;
    menu.classList.remove("floating-menu");
    clearPopoverBounds(menu);
    restore();
    trigger.setAttribute("aria-expanded", "false");
    if (restoreFocus && trigger.isConnected) trigger.focus();
    onClose();
  };
  const position = () => {
    if (!active) return;
    if (!active.trigger.isConnected) {
      close();
      return;
    }
    active.anchor = positionAnchoredMenu(active);
  };
  const toggle = (trigger: HTMLElement, menu: HTMLElement) => {
    const wasOpen = active?.menu === menu;
    close();
    if (wasOpen) {
      trigger.focus();
      return;
    }
    const restore = portalPopover(menu, trigger);
    menu.hidden = false;
    menu.classList.add("floating-menu");
    menu.setAttribute("role", "menu");
    const items = menu.querySelectorAll("button");
    for (const item of items) item.setAttribute("role", "menuitem");
    trigger.setAttribute("aria-haspopup", "menu");
    trigger.setAttribute("aria-expanded", "true");
    active = { trigger, menu, restore, anchor: null };
    position();
    items[0]?.focus({ preventScroll: true });
  };
  // List projections can replace a trigger while its menu is being used.
  const reanchor = (trigger: HTMLElement | null | undefined) => {
    if (!active) return;
    if (!trigger?.isConnected || trigger.closest("[inert]")) {
      close();
      return;
    }
    active.trigger.setAttribute("aria-expanded", "false");
    active.trigger = trigger;
    trigger.setAttribute("aria-expanded", "true");
    position();
  };
  document.addEventListener(
    "click",
    (event) => {
      if (active && !event.composedPath().includes(active.menu) && !event.composedPath().includes(active.trigger))
        close();
    },
    options,
  );
  document.addEventListener(
    "keydown",
    (event) => {
      if (!active) return;
      if (event.key === "Escape") {
        event.preventDefault();
        close(true);
      } else if (event.key === "Tab") close(true);
      else if (
        ["ArrowUp", "ArrowDown", "Home", "End"].includes(event.key) &&
        event.target instanceof Node &&
        active.menu.contains(event.target)
      ) {
        event.preventDefault();
        focusMenuItem(active.menu, event.key);
      }
    },
    options,
  );
  document.addEventListener(
    "scroll",
    (event) => {
      if (!active || (event.target instanceof Node && active.menu.contains(event.target))) return;
      if (event.target instanceof Element && event.target.contains(active.trigger)) {
        const anchor = active.trigger.getBoundingClientRect();
        // Focus can scroll the trigger before opening, with its event delivered afterwards.
        const previous = active.anchor;
        if (previous && (["left", "top", "right", "bottom"] as const).every((edge) => anchor[edge] === previous[edge]))
          return;
      }
      close();
    },
    { ...options, capture: true },
  );
  const stopTrackingViewport = watchPopoverViewport(position);
  return {
    dispose() {
      close();
      listeners.abort();
      stopTrackingViewport();
    },
    toggle,
    reanchor,
    close,
    closeFor: (container: Node | null | undefined) => {
      if (active && container?.contains(active.trigger)) close();
    },
  };
}
