import { configureAttachmentUrls } from "../../shared/attachment-urls.js";
import { errorMessage } from "../../shared/errors.js";
import { localDownloadUrl } from "../conversation-presentation/markdown.js";
import { findElement, requireElement } from "../core/dom.js";
import {
  getBrowserI18n,
  localizeAttribute,
  localizeText,
  setMessageHtml,
  setOpaqueAttribute,
  setOpaqueText,
} from "../i18n/index.js";
import { ModalDialog } from "../ui/modal-dialog.js";
import { bindPagedPreview, slidePreviewView } from "../ui/paged-preview.js";
import { readFilePreview } from "./source.js";
import { createFileTextView } from "./text-view.js";
import type {
  FilePreviewOptions,
  FilePreviewPort,
  FilePreviewTarget,
  TextPreviewTarget,
} from "../contracts/file-preview.js";

const MAX_OPEN_TABS = 9;
type FilePreviewTab = TextPreviewTarget & { name: string };

function filenameFor(path: string) {
  return path.split(/[\\/]/).at(-1) || path;
}

function displayFilename(name: string) {
  try {
    return decodeURIComponent(name);
  } catch {
    return name;
  }
}

function installPreviewStyles() {
  if (findElement("#filePreviewStyles")) return;
  const stylesheet = document.createElement("link");
  stylesheet.id = "filePreviewStyles";
  stylesheet.rel = "stylesheet";
  stylesheet.href = "/file-preview.css";
  document.head.append(stylesheet);
}

function pdfFrame(name: string, url: string) {
  const frame = document.createElement("iframe");
  frame.className = "file-preview-pdf";
  setOpaqueAttribute(frame, "title", name);
  frame.src = url;
  return frame;
}

/** Owns open files, dialog lifetime and the currently displayed file download. */
export function createFilePreview({
  t = getBrowserI18n().t,
  onBackToFiles = () => {},
  getAttachmentUrlPrefix = () => "",
}: FilePreviewOptions = {}): FilePreviewPort {
  configureAttachmentUrls(getAttachmentUrlPrefix());
  installPreviewStyles();
  const dialog = document.createElement("dialog");
  dialog.id = "filePreview";
  dialog.className = "file-preview";
  dialog.setAttribute("aria-labelledby", "filePreviewTitle");
  setMessageHtml(
    dialog,
    `<div class="file-preview-shell">
    <header class="file-preview-header">
      <div class="file-preview-heading"><strong id="filePreviewTitle"></strong><small id="filePreviewPath"></small></div>
      <button id="backToFiles" class="file-preview-back" type="button">‹</button><a id="filePreviewDownload"></a><button id="closeFilePreview" type="button">×</button>
    </header>
    <nav class="file-preview-tabs" aria-label="Open files" data-pf-aria-label="common.openFiles"><button id="closeAllFileTabs" class="file-preview-close-all" type="button"></button></nav>
    <div class="file-preview-toolbar" hidden>
      <button type="button" data-file-view="preview"></button><button type="button" data-file-view="source"></button><button type="button" data-file-view="diff" hidden></button><button type="button" data-file-view="history" hidden></button>
      <span class="file-preview-toolbar-spacer"></span>
      <button type="button" data-file-action="find"></button><button type="button" data-file-action="wrap" aria-pressed="false"></button><button type="button" data-file-action="copy"></button>
      <span class="file-preview-language"></span><span class="file-preview-readonly"></span>
    </div>
    <div id="filePreviewContent" class="file-preview-content" aria-busy="false"></div>
  </div>`,
  );
  document.body.append(dialog);
  const title = requireElement("#filePreviewTitle", dialog);
  const pathLabel = requireElement("#filePreviewPath", dialog);
  const download = requireElement("#filePreviewDownload", dialog);
  const closeButton = requireElement("#closeFilePreview", dialog);
  const backButton = requireElement("#backToFiles", dialog);
  const tabsHost = requireElement(".file-preview-tabs", dialog);
  const closeAllButton = requireElement("#closeAllFileTabs", dialog);
  const toolbar = requireElement(".file-preview-toolbar", dialog);
  const content = requireElement("#filePreviewContent", dialog);
  const modal = new ModalDialog(dialog);
  const textView = createFileTextView(toolbar, content, t, status);
  const tabs: FilePreviewTab[] = [];
  let activeTab: FilePreviewTab | null = null;
  let request: AbortController | null = null;
  let objectUrl = "";

  function closeAllTabs() {
    tabs.splice(0, tabs.length);
    activeTab = null;
    renderTabs();
    close();
  }

  function renderTabs() {
    tabsHost.replaceChildren(closeAllButton);
    localizeText(closeAllButton, "files.closeAll", undefined, t);
    closeAllButton.hidden = tabs.length === 0;
    for (const tab of tabs) {
      const item = document.createElement("div");
      item.className = `file-preview-tab${tab === activeTab ? " active" : ""}`;
      const button = document.createElement("button");
      button.type = "button";
      setOpaqueText(button, tab.name);
      setOpaqueAttribute(button, "title", tab.path);
      button.onclick = () => open(tab);
      const closeTab = document.createElement("button");
      closeTab.type = "button";
      closeTab.className = "file-preview-tab-close";
      setOpaqueText(closeTab, "×");
      closeTab.setAttribute("aria-label", `${t("common.close")} ${tab.name}`);
      closeTab.onclick = (event) => {
        event.stopPropagation();
        const index = tabs.indexOf(tab);
        tabs.splice(index, 1);
        if (tab === activeTab) {
          const next = tabs[index] || tabs[index - 1];
          if (next) open(next);
          else close();
        }
        renderTabs();
      };
      item.append(button, closeTab);
      tabsHost.append(item);
    }
  }

  function release() {
    request?.abort();
    request = null;
    textView.release();
    content.replaceChildren();
    if (objectUrl) URL.revokeObjectURL(objectUrl);
    objectUrl = "";
    content.setAttribute("aria-busy", "false");
  }

  function status(message: string) {
    const element = document.createElement("p");
    element.className = "file-preview-status";
    element.setAttribute("role", "status");
    localizeText(element, message, undefined, t);
    content.replaceChildren(element);
  }

  function closed() {
    // close events are queued. A newly opened preview owns its own resources and focus.
    if (dialog.open) return;
    release();
    modal.restoreFocus({ preventScroll: false });
  }

  function close() {
    if (!dialog.open) return;
    modal.close();
    closed();
  }

  function showDialog() {
    if (!dialog.open) {
      // The desktop file tree already owns the modal surface.
      modal.show({
        modal: !document.body.classList.contains("files-workspace"),
        returnFocus: document.activeElement instanceof HTMLElement ? document.activeElement : null,
        initialFocus: closeButton,
      });
    } else closeButton.focus();
  }

  closeButton.onclick = close;
  backButton.onclick = () => {
    close();
    onBackToFiles();
  };
  dialog.addEventListener("click", (event) => {
    if (event.target === dialog && !document.body.classList.contains("files-workspace")) close();
  });
  modal.interceptCancel(close);
  dialog.addEventListener("close", closed);

  function selectTab({ path, cwd, lineStart, lineEnd, gitStatus }: TextPreviewTarget) {
    const previous = tabs.find((item) => item.path === path && item.cwd === cwd);
    if (previous) {
      Object.assign(previous, { lineStart, lineEnd, gitStatus });
      return previous;
    }
    if (tabs.length >= MAX_OPEN_TABS) return null;
    const tab = { path, cwd, lineStart, lineEnd, gitStatus, name: filenameFor(path) };
    tabs.push(tab);
    return tab;
  }

  async function open({ path, cwd = "", lineStart = null, lineEnd = null, gitStatus = null }: FilePreviewTarget) {
    if (!path) return;
    const tab = selectTab({ path, cwd, lineStart, lineEnd, gitStatus });
    if (!tab) {
      status("common.youCanOpenUpTo9FilesAtOnceClose");
      return;
    }
    activeTab = tab;
    renderTabs();
    release();

    const controller = new AbortController();
    request = controller;
    const filename = displayFilename(tab.name);
    setOpaqueText(title, filename);
    setOpaqueText(pathLabel, `${path}${lineStart ? `:${lineStart}${lineEnd ? `-${lineEnd}` : ""}` : ""}`);
    localizeText(download, "files.download", undefined, t);
    download.href = localDownloadUrl(path, cwd);
    download.download = filename;
    localizeAttribute(closeButton, "aria-label", "files.closeFilePreview", undefined, t);
    localizeAttribute(backButton, "aria-label", "files.backToFiles", undefined, t);
    toolbar.hidden = true;
    status("common.loadingFile");
    content.setAttribute("aria-busy", "true");
    showDialog();

    // Use the same paged slide reader as the creative library, including mobile Safari.
    if (/\.pptx$/i.test(filename)) {
      setMessageHtml(content, slidePreviewView(t, "", false, false));
      bindPagedPreview(
        content,
        (page) => {
          const query = new URLSearchParams({ path, cwd, page: String(page) });
          return `/api/files/slide-preview?${query}`;
        },
        t,
        controller.signal,
        {
          unavailable: t("files.slidePreviewUnavailable"),
        },
      );
      content.setAttribute("aria-busy", "false");
      return;
    }
    // Large binary products can be downloaded directly without loading their bytes
    // into the source viewer. The normal authenticated download remains available.
    if (
      /\.(?:ppt|odp|docx?|odt|xlsx?|ods|rtf|zip|7z|tar|gz|mp3|wav|ogg|opus|m4a|flac|aac|aiff|mp4|webm|mov|m4v|mkv|avi)$/i.test(
        filename,
      )
    ) {
      status("creative.assetDownloadOnly");
      content.setAttribute("aria-busy", "false");
      return;
    }
    try {
      const file = await readFilePreview(download.href, filename, controller.signal);
      if (request !== controller || !dialog.open) return;
      if (file.kind === "pdf") {
        if (!navigator.pdfViewerEnabled) throw new Error("PDF preview is not available in this browser.");
        objectUrl = URL.createObjectURL(new Blob([file.bytes], { type: "application/pdf" }));
        content.replaceChildren(pdfFrame(filename, objectUrl));
      } else textView.show(file.text, tab);
    } catch (error) {
      if (request === controller && !controller.signal.aborted) {
        status(
          error instanceof DOMException && error.name === "TimeoutError"
            ? "files.previewTimedOut"
            : errorMessage(error) || "File unavailable",
        );
      }
    } finally {
      if (request === controller) content.setAttribute("aria-busy", "false");
    }
  }

  closeAllButton.onclick = closeAllTabs;
  return {
    open,
    close,
    get isOpen() {
      return dialog.open;
    },
  };
}
