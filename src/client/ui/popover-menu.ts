/** Keep an overlay in its trigger's top layer until its owner closes it. */
export function portalPopover(menu: HTMLElement, trigger: HTMLElement, restoreDetachedParent = false) {
  const parent = menu.parentElement;
  const placeholder = document.createComment("popover");
  menu.before(placeholder);
  (trigger.closest("dialog[open]") || document.body).append(menu);
  return () => {
    if (placeholder.isConnected || (restoreDetachedParent && placeholder.parentNode)) {
      placeholder.replaceWith(menu);
    } else if (restoreDetachedParent) {
      parent?.append(menu);
    } else {
      menu.remove();
    }
  };
}

export function popoverViewport() {
  const viewport = window.visualViewport;
  return {
    left: viewport?.offsetLeft || 0,
    top: viewport?.offsetTop || 0,
    width: viewport?.width || innerWidth,
    height: viewport?.height || innerHeight,
  };
}

export function watchPopoverViewport(update: () => void) {
  const viewport = window.visualViewport;
  window.addEventListener("resize", update);
  viewport?.addEventListener("resize", update);
  viewport?.addEventListener("scroll", update);
  return () => {
    window.removeEventListener("resize", update);
    viewport?.removeEventListener("resize", update);
    viewport?.removeEventListener("scroll", update);
  };
}

export function clearPopoverBounds(menu: HTMLElement) {
  for (const property of ["left", "top", "width", "max-height"]) menu.style.removeProperty(property);
}
