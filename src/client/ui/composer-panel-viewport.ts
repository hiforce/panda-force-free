import { popoverViewport } from "./popover-menu.js";

export function composerPanelChrome() {
  return document.querySelectorAll(".workspace-attribution, .workbench-mobile-nav");
}

/** Keep composer panels above navigation and the on-screen keyboard. */
export function composerPanelBounds() {
  const { left, top, width, height } = popoverViewport();
  let bottom = top + height - 8;
  for (const element of composerPanelChrome()) {
    if (!(element instanceof HTMLElement) || !element.getClientRects().length) continue;
    const bounds = element.getBoundingClientRect();
    if (bounds.height && bounds.top >= top && bounds.top < top + height) bottom = Math.min(bottom, bounds.top - 8);
  }
  return { left, top, width, height, bottom };
}

export function syncComposerPanelViewport(panel: HTMLElement) {
  const { top, bottom } = composerPanelBounds();
  panel.style.setProperty("--composer-panel-bottom", `${Math.max(0, innerHeight - bottom)}px`);
  panel.style.setProperty("--composer-panel-height", `${Math.max(0, bottom - top - 8)}px`);
}
