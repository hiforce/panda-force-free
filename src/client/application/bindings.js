// @ts-check

import { bindMessages } from "../i18n/index.js";
import { renderAssistantMarkdown } from "../conversation-presentation/markdown.js";
import { closestElement, findElement } from "../core/dom.js";

/**
 * @param {MouseEvent} e
 * @param {Pick<Parameters<typeof assembleBindings>[0], "imagesPort" | "panelsPort" | "identityPort">} ports
 */
function openAttachment(e, { imagesPort, panelsPort, identityPort }) {
  const target = e.target instanceof Element ? e.target : null,
    image = closestElement("[data-image-src]", target);
  if (image) {
    e.preventDefault();
    imagesPort.openImageViewer(
      image.dataset.imageSrc || "",
      image.dataset.imageTitle || findElement("img", image)?.alt || "Image",
      image.dataset.imagePath || "",
    );
    return;
  }
  const citation = closestElement("a[data-file-reference]", target);
  const path = citation?.dataset.fileReference;
  if (!citation || !path) return;
  e.preventDefault();
  const reference = {
    path,
    lineStart: Number(citation.dataset.fileLineStart) || null,
    lineEnd: Number(citation.dataset.fileLineEnd) || null,
  };
  dispatchEvent(new CustomEvent("panda-force:file-reference", { detail: reference }));
  panelsPort.filePreview.open({
    ...reference,
    cwd: citation.dataset.fileCwd || identityPort.imageCwd(),
  });
}

// Delegates global shell events after every feature interface has been assembled.
/** @param {import("./ports.js").FeatureOptions<"i18n" | "$" | "workspacePreparation" | "state", "images" | "panels" | "localization" | "synchronization" | "sidebarLayout" | "usage" | "identity" | "models" | "settings" | "workbench" | "navigation", "bindings">} options */
export function assembleBindings({
  i18n,
  $,
  workspacePreparation,
  state,
  imagesPort,
  panelsPort,
  localizationPort,
  synchronizationPort,
  sidebarLayoutPort,
  usagePort,
  identityPort,
  modelsPort,
  settingsPort,
  workbenchPort,
  navigationPort,
}) {
  function bind() {
    globalThis.__renderAssistantMarkdown = renderAssistantMarkdown;
    bindMessages(document);
    i18n.subscribe(() => workspacePreparation.refresh());
    addEventListener("pagehide", () => workspacePreparation.dispose(), {
      once: true,
    });

    i18n.subscribe(
      /** @param {Parameters<typeof localizationPort.refreshLocalizedRuntime>} args */ (...args) =>
        localizationPort.refreshLocalizedRuntime(...args),
    );
    localizationPort.refreshLocalizedRuntime();

    document.addEventListener("click", (event) => openAttachment(event, { imagesPort, panelsPort, identityPort }));
    document.addEventListener("click", (e) => {
      const path = e.composedPath();
      if (
        sidebarLayoutPort.mobileSidebarEnabled() &&
        $("#sidebar").classList.contains("mobile-open") &&
        !path.includes($("#sidebar")) &&
        !path.includes($("#toggleSidebar")) &&
        !path.includes($("#workspaceNavigationToggle"))
      )
        sidebarLayoutPort.setSidebarOpen(false);
      const composerSettings = path.some(
        (node) => node instanceof Element && ["composerSettingsButton", "composerSettingsMenu"].includes(node.id),
      );
      if (!composerSettings && !path.includes($("#modelPicker")) && !path.includes($("#modelMenu")))
        modelsPort.closeModelMenu();
      if (!composerSettings && !path.includes($("#permissionPicker")) && !path.includes($("#permissionMenu")))
        modelsPort.closePermissionMenu();
      if (!path.includes($("#sidebarSearchPanel")) && !path.includes($("#sidebarSearchButton")))
        sidebarLayoutPort.setSidebarSearchOpen(false);
    });
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState !== "visible") {
        usagePort.pauseUsageRefresh();
        return;
      }
      if (usagePort.usagePageVisible()) usagePort.loadUsage();
      if (state.modelLoadStatus === "error") modelsPort.loadModels();
      synchronizationPort.resumeSessionSync();
    });
    // A restored tab must re-arm any poller stopped while it was hidden.
    window.addEventListener("pageshow", resumeRestoredPage(synchronizationPort));

    // Focus also fires on tab restoration. Coalesce it with visibilitychange.
    addEventListener("focus", () => {
      synchronizationPort.resumeSessionSync(true);
    });

    addEventListener("online", () => synchronizationPort.resumeSessionSync());
    observeSessionSurface(synchronizationPort);

    addEventListener("resize", () => {
      panelsPort.syncOverlayPanelMode();
      sidebarLayoutPort.syncSidebarLayout();
      requestAnimationFrame(panelsPort.fitTerminal);
    });
    window.addEventListener("keydown", (e) => {
      if (e.target instanceof Element && closestElement(".terminal-host", e.target)) return;
      if (e.key === "Escape") {
        if (panelsPort.filePreview.isOpen && !$("#imageViewer").open) {
          e.preventDefault();
          panelsPort.filePreview.close();
          return;
        }
        if ($("#imageViewer").open) {
          e.preventDefault();
          imagesPort.closeImageViewer();
          return;
        }
        if ($("#filesDialog").open) {
          e.preventDefault();
          panelsPort.closeFilesDialog();
          return;
        }
        if ($("#goalDialog").open || $("#folderDialog").open || $("#fullAccessDialog").open) return;
        if (e.defaultPrevented) return;
        if (!$("#sidebarSearchPanel").hidden) {
          e.preventDefault();
          sidebarLayoutPort.setSidebarSearchOpen(false);
          return;
        }
        if ($("#settingsDialog").open) {
          // A child modal owns Escape; let its native cancel event close only that dialog.
          if (e.target instanceof Element && closestElement("dialog[open]", e.target) !== $("#settingsDialog")) return;
          e.preventDefault();
          settingsPort.closeSettings();
          return;
        }
        modelsPort.closeModelMenu();
        modelsPort.closePermissionMenu();
        if (document.body.classList.contains("side-panel-open")) panelsPort.setSidePanelOpen(false);
        else if (document.body.classList.contains("summary-panel-open")) panelsPort.setSummaryPanelOpen(false);
      }
      if (workbenchPort.workbench?.keyboard(e)) return;
      if ((e.metaKey || e.ctrlKey) && e.key === "k") {
        e.preventDefault();
        navigationPort.startNewTask();
      }
      if ((e.metaKey || e.ctrlKey) && e.key === "b") {
        e.preventDefault();
        $("#toggleSidebar").click();
      }
    });
  }

  return {
    bind,
  };
}

/** @param {import("../contracts/features.js").SynchronizationPort} sync */
function observeSessionSurface(sync) {
  let page = document.body.dataset.workbenchPage;
  const observer = new MutationObserver(() => {
    const next = document.body.dataset.workbenchPage;
    if (next === page) return;
    page = next;
    sync.resumeSessionSync(false, true);
  });
  observer.observe(document.body, { attributes: true, attributeFilter: ["data-workbench-page"] });
}

/** @param {import("../contracts/features.js").SynchronizationPort} sync */
function resumeRestoredPage(sync) {
  return (/** @type {PageTransitionEvent} */ event) => {
    if (event.persisted) sync.resumeSessionSync();
  };
}
