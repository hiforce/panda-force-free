import type { WorkbenchChromeOptions, WorkbenchLayout, WorkspaceWidth } from "../contracts/workbench-chrome.js";
import { storage, STORAGE_KEYS } from "../core/storage.js";

/** Width is persistent; focus is temporary and never changes session preferences. */
type LayoutOptions = Pick<
  WorkbenchChromeOptions,
  "readSidebar" | "setSidebar" | "readDetails" | "setDetails" | "hasSession"
>;

export function createWorkbenchLayout(options: LayoutOptions): WorkbenchLayout {
  let beforeFocus: { navigation: boolean; details: boolean } | null = null;
  let beforeDocument: { navigation: boolean } | null = null;
  const normalized = (value: string | null): WorkspaceWidth =>
    value === "wide" || value === "fill" ? value : "comfortable";
  function readWidth() {
    return normalized(document.documentElement.dataset.workbenchWidth || storage.get(STORAGE_KEYS.layout));
  }
  function setWidth(value: string) {
    const width = normalized(value);
    document.documentElement.dataset.workbenchWidth = width;
    storage.set(STORAGE_KEYS.layout, width);
  }
  function setFocus(focused: boolean) {
    if (focused === Boolean(beforeFocus)) return;
    if (focused) {
      beforeFocus = { navigation: options.readSidebar(), details: options.readDetails() };
      options.setSidebar(false, { temporary: true });
      options.setDetails(false, { temporary: true });
    } else if (beforeFocus) {
      const previous = beforeFocus;
      beforeFocus = null;
      options.setSidebar(previous.navigation, { temporary: true });
      if (options.hasSession()) options.setDetails(previous.details, { temporary: true });
    }
    document.body.classList.toggle("workbench-focus", Boolean(beforeFocus));
  }
  function setPanel(panel: "navigation" | "details", open: boolean) {
    if (beforeFocus) setFocus(false);
    if (panel === "navigation") options.setSidebar(open, { temporary: Boolean(beforeDocument) });
    else options.setDetails(open);
  }
  function setDocumentFocus(active: boolean) {
    if (active === Boolean(beforeDocument)) return;
    if (active) {
      beforeDocument = {
        navigation:
          beforeFocus?.navigation ??
          (matchMedia("(min-width:768px)").matches
            ? options.readSidebar()
            : storage.get(STORAGE_KEYS.sidebarOpen) !== "false"),
      };
      if (beforeFocus) beforeFocus.navigation = false;
      document.body.classList.add("document-navigation-focus");
      options.setSidebar(false, { temporary: true });
    } else if (beforeDocument) {
      const previous = beforeDocument;
      beforeDocument = null;
      document.body.classList.remove("document-navigation-focus");
      if (beforeFocus) beforeFocus.navigation = previous.navigation;
      else options.setSidebar(matchMedia("(min-width:768px)").matches && previous.navigation, { temporary: true });
    }
  }
  function reconcileViewport() {
    if (!beforeFocus || matchMedia("(min-width: 768px)").matches) return;
    // Desktop panel preferences must never open modal drawers during a resize to H5.
    beforeFocus = null;
    document.body.classList.remove("workbench-focus");
    options.setSidebar(false, { temporary: true });
    options.setDetails(false, { temporary: true });
  }
  document.documentElement.dataset.workbenchWidth = normalized(storage.get(STORAGE_KEYS.layout));
  return {
    readWidth,
    setWidth,
    isFocused: () => Boolean(beforeFocus),
    setFocus,
    setPanel,
    setDocumentFocus,
    reconcileViewport,
  };
}
