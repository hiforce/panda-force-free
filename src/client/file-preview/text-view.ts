import type { Translate } from "../../shared/i18n/messages.js";
import { createCodeViewer, languageName } from "./code-viewer.js";
import { renderAssistantMarkdown } from "../conversation-presentation/markdown.js";
import { findElements, requireElement } from "../core/dom.js";
import { httpErrorText } from "../i18n/errors.js";
import { localizeAttribute, localizeText, setMessageHtml, setOpaqueText } from "../i18n/index.js";
import { previewDiff, previewHistory, readPreviewGit, type GitMode } from "./git-view.js";
import type { TextPreviewTarget } from "../contracts/file-preview.js";

const MAX_LINES = 20000;
const MAX_HIGHLIGHT_BYTES = 256 * 1024;
const MAX_HIGHLIGHT_LINE = 8 * 1024;
const viewLabels = {
  preview: "common.preview",
  source: "common.source",
  diff: "common.diff",
  history: "common.history",
} as const;
type PreviewMode = keyof typeof viewLabels;
type Editor = ReturnType<typeof createCodeViewer>;

function previewNotice(
  label: "files.onlyTheFirst20000LinesAreShown" | "files.syntaxHighlightingWasDisabledForThisLargeFileToKeep",
  t: Translate,
  className: string,
) {
  const notice = document.createElement("p");
  notice.className = className;
  localizeText(notice, label, undefined, t);
  return notice;
}

/** The selected text view owns its Git read, editor and clipboard feedback. */
export function createFileTextView(
  toolbar: HTMLElement,
  content: HTMLElement,
  t: Translate,
  status: (message: string) => void,
) {
  const buttons = findElements("[data-file-view]", toolbar);
  const find = requireElement('[data-file-action="find"]', toolbar);
  const wrapButton = requireElement('[data-file-action="wrap"]', toolbar);
  const copy = requireElement('[data-file-action="copy"]', toolbar);
  const language = requireElement(".file-preview-language", toolbar);
  const readonly = requireElement(".file-preview-readonly", toolbar);
  const actions = [find, wrapButton, copy];
  let gitRead: AbortController | null = null;
  let editor: Editor | null = null;
  let copyReset: ReturnType<typeof setTimeout> | undefined;
  let wrap = globalThis.matchMedia?.("(max-width:720px), (pointer:coarse)").matches ?? false;

  function release() {
    gitRead?.abort();
    gitRead = null;
    editor?.destroy();
    editor = null;
    clearTimeout(copyReset);
  }

  function updateWrap() {
    setOpaqueText(wrapButton, wrap ? t("files.unwrap") : t("files.wrap"));
    wrapButton.setAttribute("aria-label", wrap ? t("files.disableWordWrap") : t("files.enableWordWrap"));
    wrapButton.setAttribute("aria-pressed", String(wrap));
  }

  async function copyFrom(view: Editor) {
    let label: "common.copied" | "files.copyFailed" = "common.copied";
    let duration = 1400;
    try {
      await view.copy();
    } catch {
      label = "files.copyFailed";
      duration = 1800;
    }
    if (editor !== view) return;
    localizeText(copy, label, undefined, t);
    clearTimeout(copyReset);
    copyReset = setTimeout(() => {
      if (editor === view && copy.isConnected) localizeText(copy, "files.copy", undefined, t);
    }, duration);
  }

  async function showGit(mode: GitMode, target: TextPreviewTarget, commit?: string) {
    gitRead?.abort();
    const read = new AbortController();
    gitRead = read;
    try {
      const result = await readPreviewGit(mode, { ...target, commit }, read.signal);
      if (gitRead !== read || read.signal.aborted) return;
      if (result.mode === "diff") {
        content.replaceChildren(previewDiff(result.diff));
      } else if (result.items.length) {
        content.replaceChildren(previewHistory(result.items, (hash) => void showGit("diff", target, hash)));
      } else status("No Git history found.");
    } catch (error) {
      if (gitRead === read && !read.signal.aborted) {
        status(
          error instanceof DOMException && error.name === "TimeoutError"
            ? "files.previewTimedOut"
            : httpErrorText(error, t, "errors.couldNotLoadFiles"),
        );
      }
    }
  }

  function showSource(text: string, lines: string[], { path, lineStart, lineEnd }: TextPreviewTarget) {
    // Limit both total work and individual long lines on narrow or touch displays.
    const syntaxHighlight =
      new TextEncoder().encode(text).byteLength <= MAX_HIGHLIGHT_BYTES &&
      lines.every((line) => line.length <= MAX_HIGHLIGHT_LINE);
    localizeText(find, "files.find", undefined, t);
    localizeAttribute(find, "aria-label", "files.findInFile", undefined, t);
    updateWrap();
    localizeText(copy, "files.copy", undefined, t);
    localizeAttribute(copy, "aria-label", "files.copyFile", undefined, t);
    const host = document.createElement("div");
    host.className = "file-preview-editor";
    content.replaceChildren(host);
    const view = createCodeViewer(host, {
      text: lines.slice(0, MAX_LINES).join("\n"),
      path,
      lineStart,
      lineEnd,
      wrap,
      syntaxHighlight,
    });
    editor = view;
    find.onclick = () => view.find();
    wrapButton.onclick = () => {
      wrap = !wrap;
      view.setWrap(wrap);
      updateWrap();
    };
    copy.onclick = () => void copyFrom(view);
    if (lines.length > MAX_LINES)
      content.append(previewNotice("files.onlyTheFirst20000LinesAreShown", t, "file-preview-status"));
    if (
      !syntaxHighlight &&
      /\.(?:js|jsx|ts|tsx|json|jsonc|md|markdown|mdown|css|html|htm|py|rs|sql|xml|svg)$/i.test(path)
    ) {
      content.append(
        previewNotice(
          "files.syntaxHighlightingWasDisabledForThisLargeFileToKeep",
          t,
          "file-preview-status file-preview-performance-notice",
        ),
      );
    }
    requestAnimationFrame(() => {
      if (editor === view) view.revealLines(lineStart, lineEnd);
    });
  }

  function show(text: string, target: TextPreviewTarget) {
    const { path, cwd, lineStart, gitStatus } = target;
    const markdown = /\.(?:md|markdown|mdown)$/i.test(path);
    const lines = text.replace(/\r\n?/g, "\n").split("\n");
    toolbar.hidden = false;
    setOpaqueText(language, languageName(path));
    localizeText(readonly, "files.readOnly", undefined, t);

    function render(mode: PreviewMode) {
      release();
      content.scrollTop = 0;
      for (const button of buttons) button.setAttribute("aria-pressed", String(button.dataset.fileView === mode));
      for (const action of actions) action.hidden = mode !== "source";
      switch (mode) {
        case "diff":
        case "history":
          void showGit(mode, target);
          break;
        case "preview": {
          const article = document.createElement("article");
          article.className = "message-text file-preview-markdown";
          setMessageHtml(article, renderAssistantMarkdown(text, { cwd }));
          content.replaceChildren(article);
          break;
        }
        case "source":
          showSource(text, lines, target);
      }
    }

    for (const button of buttons) {
      const mode = button.dataset.fileView as PreviewMode;
      button.hidden = mode === "diff" || mode === "history" ? !gitStatus : !markdown;
      localizeText(button, viewLabels[mode], undefined, t);
      button.onclick = () => render(mode);
    }
    render(markdown && !lineStart ? "preview" : "source");
  }

  return { show, release };
}
