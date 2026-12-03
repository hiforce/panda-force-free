import type { Translate } from "../../../shared/i18n/messages.js";
import { escapeHtml as e } from "../../../shared/html.js";
import { setMessageHtml, localizeText, localizeAttribute, messageHtml } from "../../i18n/index.js";
import { readerIcon, readerMore } from "../../ui/reader-toolbar.js";
import { action, editor as editorView } from "../views.js";
import {
  presentDocumentContentActions,
  presentDocumentPreviewButton,
  presentDocumentReaderTitle,
} from "../editor-bindings.js";
import type { FileEditorSession } from "./session.js";

export interface FileEditorToolbar {
  commands: HTMLElement;
  title: HTMLElement;
}

export function renderFileEditor(
  host: HTMLElement,
  t: Translate,
  session: Pick<FileEditorSession, "snapshot" | "working">,
  publishing: boolean,
  toolbar?: FileEditorToolbar,
) {
  const {
    snapshot: { saved },
    working,
  } = session;
  setMessageHtml(
    host,
    editorView(t, saved, working, {
      authoring: true,
      publishing: !!publishing,
      separateCommands: !!toolbar,
    }),
  );
  for (const name of ["images", "import-images", "languages"])
    host.querySelector(`[data-doc-action="${name}"]`)?.remove();
  host
    .querySelector(".document-rich-status span:last-child")
    ?.replaceChildren(document.createTextNode(t("documents.filePreviewHint")));
  host.dataset.fileEditor = "true";
  if (toolbar) {
    const menu =
      action(t, "documents.retryChanges", "retry") +
      `<button type="button" class="wb-button" data-authoring-action="copy-content">${messageHtml("creative.copy", {}, t)}</button>` +
      action(t, "documents.markdownExport", "export") +
      action(t, "documents.documentProperties", "properties") +
      action(t, "documents.history", "history") +
      (publishing ? action(t, "documents.publishDocument", "publishing") : "") +
      '<p class="creative-reader-menu-caption"><span class="document-revision"></span></p>';
    setMessageHtml(
      toolbar.commands,
      '<span id="documentSaveState" class="sr-only" role="status"></span>' +
        readerIcon(
          t,
          "documents.insertContent",
          "plus",
          'data-doc-action="insert-content" aria-haspopup="menu" aria-expanded="false"',
        ) +
        readerIcon(t, "documents.saveVersion", "save", 'data-doc-action="save"') +
        readerIcon(t, "documents.editDocument", "pencil", 'data-doc-action="edit"') +
        readerIcon(t, "documents.doneEditing", "check", 'data-doc-action="preview"') +
        readerMore(t, menu, "document-editor-more"),
    );
  } else {
    const footer = document.createElement("div");
    footer.className = "document-file-commands";
    setMessageHtml(
      footer,
      `${action(t, "documents.saveVersion", "save", "", true)}${action(t, "documents.retryChanges", "retry")}`,
    );
    host.querySelector(".document-editor-actions")!.prepend(footer);
  }
  const conflict = document.createElement("aside");
  conflict.className = "document-conflict file-editor-conflict";
  conflict.hidden = true;
  conflict.setAttribute("role", "alert");
  setMessageHtml(
    conflict,
    `<p>${e(t("documents.localRecovery"))}</p>${action(t, "documents.discardWorking", "discard")}`,
  );
  host.querySelector(".document-canvas")!.prepend(conflict);
}

export function presentFileEditorMode(host: HTMLElement, t: Translate, preview: boolean, toolbar?: FileEditorToolbar) {
  if (toolbar) {
    const commands = toolbar.commands;
    for (const name of ["preview", "insert-content"])
      commands.querySelector<HTMLElement>(`[data-doc-action="${name}"]`)!.hidden = preview;
    commands.querySelector<HTMLElement>('[data-doc-action="edit"]')!.hidden = !preview;
  } else {
    presentDocumentPreviewButton(host, preview, t);
  }
}

export function presentFileEditorStatus(
  host: HTMLElement,
  t: Translate,
  s: Pick<FileEditorSession, "working" | "snapshot" | "busy" | "unsent" | "dirty" | "uncertain" | "conflict">,
  {
    changed,
    failed,
    insertReady,
    saving,
    toolbar,
  }: {
    changed: boolean;
    failed: boolean;
    insertReady: boolean;
    saving: boolean;
    toolbar?: FileEditorToolbar;
  },
) {
  const commands = toolbar?.commands ?? host;
  presentDocumentReaderTitle(host, s.working.title);
  if (toolbar) {
    const label = s.working.title || s.snapshot.saved.document.title;
    toolbar.title.textContent = label;
    toolbar.title.title = label;
  }
  localizeText(
    commands.querySelector("#documentSaveState"),
    failed
      ? "documents.draftFailed"
      : s.busy
        ? "documents.draftPending"
        : s.unsent
          ? "documents.unsaved"
          : s.dirty
            ? "documents.draftStored"
            : "documents.versionSaved",
    undefined,
    t,
  );
  localizeText(
    commands.querySelector(".document-revision"),
    "documents.revision",
    { number: s.snapshot.saved.document.revision },
    t,
  );
  for (const button of commands.querySelectorAll<HTMLButtonElement>('[data-doc-action="save"]')) {
    button.disabled = saving || s.conflict || (!s.dirty && !s.uncertain);
    if (toolbar)
      localizeAttribute(
        button,
        "data-tooltip",
        !s.dirty && !s.uncertain && !s.busy ? "documents.versionSaved" : "documents.saveVersion",
        {},
        t,
      );
    else localizeText(button, "documents.saveVersion", undefined, t);
  }
  const retry = commands.querySelector<HTMLButtonElement>('[data-doc-action="retry"]')!;
  retry.hidden = !s.uncertain && !failed;
  retry.disabled = saving || s.conflict;
  host.querySelector<HTMLElement>(".document-conflict")!.hidden = !s.conflict;
  presentDocumentContentActions(commands, t, {
    insertReady,
    changed,
    saving,
    publishLabel: "documents.publishDocument",
  });
}
