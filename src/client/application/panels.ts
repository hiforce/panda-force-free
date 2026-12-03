import { checkAuthentication } from "../core/http-client.js";
import { localizeText, setOpaqueText } from "../i18n/index.js";
import { findElements, requireElement } from "../core/dom.js";

import { createBrowserController } from "../workspace-tools/browser-panel-controller.js";
import { createFilesPanel } from "../workspace/files-panel.js";
import { createFilePreview } from "../file-preview/lazy.js";
import { storage, STORAGE_KEYS } from "../core/storage.js";
import { createTerminalPanel } from "../workspace-tools/terminal-panel.js";
import { ModalDialog } from "../ui/modal-dialog.js";

import type { MessageId } from "../../shared/i18n/messages.js";
import type { PanelsPort, WorkspacePort } from "../contracts/features.js";
import type { FeatureOptions } from "./ports.js";

type PanelsOptions = FeatureOptions<
  "viewUpdates" | "mutations" | "t" | "shortPath" | "$" | "state",
  "notices" | "settings" | "usage",
  "panels"
> & {
  openFolderPicker: WorkspacePort["openFolderPicker"];
};
const sidePanelTitles: Record<string, MessageId> = {
  launcher: "common.newTab",
  review: "common.review",
  browser: "common.browser",
  terminal: "common.terminal",
  "side-task": "common.sideTasks",
};

function createPanelOverlay({ $, viewUpdates }: Pick<PanelsOptions, "$" | "viewUpdates">) {
  function overlayPanelsEnabled() {
    return matchMedia("(max-width:1200px)").matches;
  }
  function setOverlayBackgroundInert(inert: boolean) {
    for (const selector of [".topbar", ".sidebar", ".conversation-shell"]) {
      const node = $(selector);
      if (node) node.inert = inert;
    }
  }
  function focusPanel(panel: HTMLElement, closeButton: HTMLElement) {
    if (!overlayPanelsEnabled()) return;
    setOverlayBackgroundInert(true);
    panel.setAttribute("aria-modal", "true");
    requestAnimationFrame(() => closeButton.focus());
  }
  function restorePanelFocus(panel: HTMLElement, target: HTMLElement | null) {
    panel.setAttribute("aria-modal", "false");
    if (!document.body.classList.contains("side-panel-open") && !document.body.classList.contains("summary-panel-open"))
      setOverlayBackgroundInert(false);
    if (overlayPanelsEnabled() && target?.isConnected) requestAnimationFrame(() => target.focus());
  }
  function syncOverlayPanelMode() {
    const overlay = overlayPanelsEnabled(),
      sideOpen = document.body.classList.contains("side-panel-open"),
      summaryOpen = document.body.classList.contains("summary-panel-open");
    setOverlayBackgroundInert(overlay && (sideOpen || summaryOpen));
    $("#sidePanel").setAttribute("aria-modal", String(overlay && sideOpen));
    $("#summaryPanel").setAttribute("aria-modal", String(overlay && summaryOpen));
    if (overlay) {
      const panel = summaryOpen ? $("#summaryPanel") : sideOpen ? $("#sidePanel") : null,
        close = summaryOpen ? $("#closeSummaryPanel") : sideOpen ? $("#closeSidePanel") : null;
      if (panel && close && !panel.contains(document.activeElement)) requestAnimationFrame(() => close.focus());
    }
    viewUpdates.request("review");
  }
  return { overlayPanelsEnabled, focusPanel, restorePanelFocus, syncOverlayPanelMode };
}

// Own panel visibility, while the overlay adapter owns focus and background inertness.
export function assemblePanels(options: PanelsOptions): PanelsPort {
  const { $, t, state, shortPath, viewUpdates, mutations, noticesPort, settingsPort, usagePort, openFolderPicker } =
    options;
  const { overlayPanelsEnabled, focusPanel, restorePanelFocus, syncOverlayPanelMode } = createPanelOverlay(options);
  const filePreview = createFilePreview({
    t,
    onBackToFiles: () => openFilesDialog(),
    getAttachmentUrlPrefix: () => state.config.attachmentUrlPrefix,
    onError: () => {
      checkAuthentication();
      noticesPort.addPersistentError(t("errors.couldNotLoadFilePreviewPleaseRetry"));
    },
  });
  const filesDialog = requireElement("#filesDialog");
  const filesModal = new ModalDialog(filesDialog);
  const filesPanel = createFilesPanel({
    t,
    onOpenFile: (reference) => {
      if (!matchMedia("(min-width: 900px)").matches) closeFilesDialog();
      filePreview.open(reference);
    },
    onChooseProject: () => {
      closeFilesDialog();
      openFolderPicker();
    },
    shortPath,
  });
  let sidePanelReturnFocus: HTMLElement | null = null;
  let summaryPanelReturnFocus: HTMLElement | null = null;
  const {
    dispose: disposeTerminal,
    fitTerminal,
    openTerminal,
  } = createTerminalPanel({
    $,
    t,
    getCwd: () => currentTerminalCwd(),
    onAuthCheck: () => checkAuthentication(),
  });
  const { browserState, navigateBrowser, moveBrowserHistory, updateBrowserControls } = createBrowserController({
    $,
  });
  function openBrowserPanel() {
    const tab = $("#utilityTab");
    localizeText(tab, "common.browser", undefined);
    tab.dataset.sidePanelTab = "browser";
    tab.hidden = false;
    setSidePanelOpen(true, false);
    setSidePanelView("browser");
    updateBrowserControls();
    if (browserState.index < 0 && !overlayPanelsEnabled()) requestAnimationFrame(() => $("#browserUrl").focus());
  }
  function setSidePanelView(view: string, title?: string | null) {
    const launcher = view === "launcher",
      review = view === "review",
      utility = view === "utility",
      browser = view === "browser",
      terminal = view === "terminal",
      sideTask = view === "side-task";
    $("#sidePanelLauncher").hidden = !launcher;
    $("#reviewPanelContent").hidden = !review;
    $("#browserPanel").hidden = !browser;
    $("#sideTerminalPanel").hidden = !terminal;
    $("#sideTaskPanel").hidden = !sideTask;
    $("#utilityPanelContent").hidden = !utility;
    for (const tab of findElements(".side-panel-tab")) {
      const selected = tab.dataset.sidePanelTab === view;
      tab.classList.toggle("active", selected);
      tab.setAttribute("aria-selected", String(selected));
    }
    $("#newTab").hidden = false;
    if (review) $("#reviewTab").hidden = false;
    if (utility || browser || terminal || sideTask) $("#utilityTab").hidden = false;
    const titleKey = Object.hasOwn(sidePanelTitles, view) ? sidePanelTitles[view] : undefined;
    if (titleKey) localizeText($("#sidePanelTitle"), titleKey);
    else setOpaqueText($("#sidePanelTitle"), title || $("#utilityTab").textContent);
    if (view !== "utility") filesPanel?.close();
    viewUpdates.request("review");
    if (terminal) requestAnimationFrame(openTerminal);
    if (sideTask) viewUpdates.request("sideTasks");
    if (overlayPanelsEnabled() && document.body.classList.contains("side-panel-open"))
      requestAnimationFrame(() => $("#closeSidePanel").focus());
  }
  const openReviewPanel: PanelsPort["openReviewPanel"] = (review = null) => {
    mutations.set("activeReview", review || [...state.turnDiffs.values()].at(-1) || state.activeReview);
    setSidePanelOpen(true, false);
    setSidePanelView("review");
  };
  function openFilesDialog() {
    if (!filesDialog) return;
    setSidePanelOpen(false, false);
    document.body.classList.add("files-workspace");
    $("#filesPanel").hidden = false;
    filesPanel?.open({
      cwd: state.active?.cwd || state.config.defaultCwd || "",
      project: $("#projectName").textContent || "",
    });
    if (!filesDialog.open) filesModal.show({ modal: !matchMedia("(min-width: 900px)").matches });
    $("#toggleFilesPanel").setAttribute("aria-expanded", "true");
    $("#toggleFilesPanel").setAttribute("aria-pressed", "true");
    viewUpdates.request("sessionWorkspace");
    requestAnimationFrame(() => $("#filesSearch").focus());
  }
  function closeFilesDialog() {
    if (filesDialog?.open) filesModal.close();
    else {
      filesPanel?.close();
      $("#filesPanel").hidden = true;
    }
    document.body.classList.remove("files-workspace");
    $("#toggleFilesPanel").setAttribute("aria-expanded", "false");
    $("#toggleFilesPanel").setAttribute("aria-pressed", "false");
    viewUpdates.request("sessionWorkspace");
  }
  function openUtilityPanel(kind: string) {
    switch (kind) {
      case "files":
        return openFilesDialog();
      case "browser":
        return openBrowserPanel();
      case "terminal":
      case "side-task": {
        const tab = $("#utilityTab");
        localizeText(tab, sidePanelTitles[kind], undefined);
        tab.dataset.sidePanelTab = kind;
        setSidePanelOpen(true, false);
        setSidePanelView(kind);
      }
    }
  }
  function toggleFilesPanel() {
    if (filesDialog?.open) {
      closeFilesDialog();
      return;
    }
    openFilesDialog();
  }
  function setSidePanelOpen(open: boolean, reset = true) {
    const panel = $("#sidePanel"),
      trigger = $("#toggleSidePanel"),
      wasOpen = !panel.hidden;
    if (open) {
      setSummaryPanelOpen(false);
      if (!wasOpen) {
        sidePanelReturnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : trigger;
        panel.hidden = false;
        document.body.classList.add("side-panel-open");
        trigger.setAttribute("aria-pressed", "true");
        trigger.setAttribute("aria-expanded", "true");
      }
      if (reset) setSidePanelView("launcher", "New tab");
      if (!wasOpen) focusPanel(panel, $("#closeSidePanel"));
    } else {
      panel.hidden = true;
      document.body.classList.remove("side-panel-open", "review-split-open");
      trigger.setAttribute("aria-pressed", "false");
      trigger.setAttribute("aria-expanded", "false");
      restorePanelFocus(panel, sidePanelReturnFocus);
      sidePanelReturnFocus = null;
    }
    viewUpdates.request("sessionWorkspace");
  }
  function openUsageSummary() {
    if (settingsPort.settingsRoutePage()) history.replaceState({}, "", "/");
    settingsPort.hideSettings();
    setSummaryPanelOpen(true);
    $(".summary-panel-scroll").scrollTop = 0;
  }
  function setSummaryPanelOpen(open: boolean) {
    const panel = $("#summaryPanel"),
      trigger = $("#toggleSummaryPanel");
    if (open) {
      setSidePanelOpen(false, false);
      summaryPanelReturnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : trigger;
      panel.hidden = false;
      document.body.classList.add("summary-panel-open");
      trigger.setAttribute("aria-pressed", "true");
      trigger.setAttribute("aria-expanded", "true");
      viewUpdates.request("details");
      usagePort.renderUsage();
      usagePort.loadUsage();
      focusPanel(panel, $("#closeSummaryPanel"));
    } else {
      usagePort.pauseUsageRefresh();
      panel.hidden = true;
      document.body.classList.remove("summary-panel-open");
      trigger.setAttribute("aria-pressed", "false");
      trigger.setAttribute("aria-expanded", "false");
      restorePanelFocus(panel, summaryPanelReturnFocus);
      summaryPanelReturnFocus = null;
    }
    viewUpdates.request("sessionWorkspace");
  }
  function currentTerminalCwd() {
    const path =
      state.active?.cwd ||
      storage.get(STORAGE_KEYS.project) ||
      state.config.defaultCwd ||
      $("#projectPath").textContent ||
      ".";
    return path.startsWith("~") ? state.config.home + path.slice(1) : path;
  }
  function bind() {
    $("#newTab").onclick = () => setSidePanelView("launcher", "New tab");
    $("#reviewTab").onclick = () => openReviewPanel(state.activeReview);
    $("#utilityTab").onclick = () =>
      setSidePanelView($("#utilityTab").dataset.sidePanelTab ?? "", $("#utilityTab").textContent);
    $("#openSidePanelTab").onclick = () => setSidePanelView("launcher", "New tab");
    for (const action of findElements("[data-side-panel-action]"))
      action.onclick = () =>
        action.dataset.sidePanelAction === "review"
          ? openReviewPanel()
          : openUtilityPanel(action.dataset.sidePanelAction ?? "");
    $("#browserAddressForm").onsubmit = (event) => {
      event.preventDefault();
      navigateBrowser($("#browserUrl").value);
    };
    $("#browserBack").onclick = () => moveBrowserHistory(-1);
    $("#browserForward").onclick = () => moveBrowserHistory(1);
    $("#browserRefresh").onclick = () =>
      browserState.index >= 0 && navigateBrowser(browserState.history[browserState.index], { push: false });
    $("#toggleSummaryPanel").onclick = () => setSummaryPanelOpen(Boolean($("#summaryPanel").hidden));
    $("#toggleFilesPanel").onclick = toggleFilesPanel;
    $("#closeFilesDialog").onclick = closeFilesDialog;
    filesDialog?.addEventListener("close", () => {
      if (filesDialog.open) return;
      filesPanel?.close();
      $("#filesPanel").hidden = true;
      $("#toggleFilesPanel").setAttribute("aria-expanded", "false");
      $("#toggleFilesPanel").setAttribute("aria-pressed", "false");
    });
    $("#toggleSidePanel").onclick = () => setSidePanelOpen(Boolean($("#sidePanel").hidden));
    $("#closeSidePanel").onclick = () => setSidePanelOpen(false);
    $("#closeSummaryPanel").onclick = () => setSummaryPanelOpen(false);
  }
  return {
    openUtilityPanel,
    dispose: disposeTerminal,
    setSummaryPanelOpen,
    closeFilesDialog,
    setSidePanelOpen,
    bind,
    openReviewPanel,
    openFilesDialog,
    setSidePanelView,
    openUsageSummary,
    navigateBrowser,
    browserState,
    filePreview,
    syncOverlayPanelMode,
    fitTerminal,
  };
}
