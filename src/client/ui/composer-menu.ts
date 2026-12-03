import { composerPanelBounds, composerPanelChrome } from "./composer-panel-viewport.js";
import { clearPopoverBounds, portalPopover, watchPopoverViewport } from "./popover-menu.js";

const overlays = new WeakMap<HTMLElement, () => void>();

export function restoreSessionMenu(menu: HTMLElement) {
  overlays.get(menu)?.();
}

/** Keep composer menus outside clipped reading columns and in their current top layer. */
export function mountSessionMenu(menu: HTMLElement, trigger: HTMLButtonElement, close: () => void) {
  restoreSessionMenu(menu);
  const restore = portalPopover(menu, trigger, true);
  const preferredWidth = parseFloat(getComputedStyle(menu).width) || 310;
  menu.classList.add("session-menu-overlay");
  let frame = 0;
  const position = () => {
    frame = 0;
    if (!trigger.isConnected || trigger.closest("[hidden], [inert]") || !trigger.getClientRects().length) {
      close();
      return;
    }
    const { left, top, width, bottom } = composerPanelBounds(),
      mobile = matchMedia("(max-width: 767px)").matches;
    const menuWidth = Math.max(0, Math.min(mobile ? 480 : preferredWidth, width - 16));
    menu.style.width = `${menuWidth}px`;
    menu.style.maxHeight = `${Math.max(0, Math.min(420, bottom - top - 8))}px`;
    const bounds = menu.getBoundingClientRect(),
      anchor = trigger.getBoundingClientRect();
    const above = anchor.top - bounds.height - 6;
    const y = mobile ? bottom - bounds.height : above >= top + 8 ? above : anchor.bottom + 6;
    menu.style.left = `${mobile ? left + (width - menuWidth) / 2 : Math.max(left + 8, Math.min(anchor.left, left + width - menuWidth - 8))}px`;
    menu.style.top = `${Math.max(top + 8, Math.min(y, bottom - bounds.height))}px`;
  };
  const schedule = () => {
    if (!frame) frame = requestAnimationFrame(position);
  };
  const observer = new ResizeObserver(schedule);
  observer.observe(menu);
  for (const element of composerPanelChrome()) observer.observe(element);
  const page = document.body.dataset.workbenchPage;
  const lifecycle = new MutationObserver(() => {
    if (document.body.dataset.workbenchPage !== page) close();
    else schedule();
  });
  lifecycle.observe(document.body, {
    subtree: true,
    childList: true,
    attributes: true,
    attributeFilter: ["hidden", "inert", "data-workbench-page"],
  });
  const stopTrackingViewport = watchPopoverViewport(schedule);
  overlays.set(menu, () => {
    overlays.delete(menu);
    observer.disconnect();
    lifecycle.disconnect();
    cancelAnimationFrame(frame);
    stopTrackingViewport();
    menu.classList.remove("session-menu-overlay");
    clearPopoverBounds(menu);
    restore();
  });
  position();
}

export function focusMenuSelection(menu: HTMLElement) {
  const close = menu.querySelector<HTMLElement>(".session-menu-close");
  const selected =
    menu.querySelector<HTMLElement>('input[type="range"]:not(:disabled)') ||
    menu.querySelector<HTMLElement>('[aria-checked="true"]:not(:disabled)') ||
    menu.querySelector<HTMLElement>("button:not(.session-menu-close):not(:disabled)") ||
    close;
  if (selected?.getClientRects().length) selected.focus({ preventScroll: true });
}
export function bindMenuDismiss(
  menu: HTMLElement,
  trigger: HTMLButtonElement | (() => HTMLButtonElement),
  close: () => void,
  signal?: AbortSignal,
) {
  const dismiss = () => {
    close();
    (typeof trigger === "function" ? trigger() : trigger).focus({ preventScroll: true });
  };
  menu.addEventListener(
    "click",
    (event) => {
      if (event.target instanceof Element && event.target.closest(".session-menu-close")) dismiss();
    },
    { signal },
  );
  menu.addEventListener(
    "keydown",
    (event) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      dismiss();
    },
    { signal },
  );
}
