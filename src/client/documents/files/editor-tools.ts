import type { DocumentRecord } from "../../../shared/documents/contracts.js";
import { escapeHtml } from "../../../shared/html.js";
import type { Translate } from "../../../shared/i18n/messages.js";
import type { DocumentPublicationActions } from "../action-port.js";
import { DocumentApiError } from "../api.js";
import type { DocumentDialogs } from "../dialogs.js";
import type { DocumentEditorViewLifetime } from "../editor-bindings.js";
import type { DocumentModal } from "../modal.js";
import { fileDocumentApi } from "./api.js";
import { fileHistory } from "./history.js";
import type { FileEditorSession } from "./session.js";

interface ToolOptions {
  t: Translate;
  project: string;
  id: string;
  modal: DocumentModal;
  dialogs: DocumentDialogs;
  view: Pick<DocumentEditorViewLifetime, "host" | "complete">;
  session: FileEditorSession;
  publishing?: DocumentPublicationActions;
  current(): boolean;
  changed(): boolean;
  saving(): boolean;
  capture(): void;
  paint(): void;
  discarded(): void;
  saved(record: DocumentRecord): void;
  error(error: unknown): void;
}

/** Network and modal commands may finish after a replacement editor takes the canvas. */
export async function runFileEditorTool(name: string, tools: ToolOptions) {
  const { session, t, modal, dialogs, view, current, saving } = tools;
  switch (name) {
    case "publishing":
      return publishFile(tools);
    case "properties": {
      const result = await dialogs.properties(session.working.locale);
      if (result && current()) {
        view.host!.querySelector<HTMLInputElement>("#documentLocale")!.value = result.locale;
        tools.capture();
      }
      return;
    }
    case "discard": {
      if (saving()) return;
      const confirm = await modal.form(
        t("documents.discardWorking"),
        `<p>${escapeHtml(t("documents.discardWorkingHint"))}</p>`,
        t("documents.discardWorking"),
        async () => true,
        { tone: "danger" },
      );
      if (confirm && current()) await view.complete(() => session.discard(), tools.discarded);
      return;
    }
    case "history": {
      if (saving()) return;
      if (session.dirty || session.uncertain) {
        tools.error(new DocumentApiError(409, { messageId: "documents.saveBeforeRestore" }));
        return;
      }
      const revision = await fileHistory(t, modal, fileDocumentApi(tools.project, tools.id));
      if (revision && current())
        await view.complete(
          () => session.restore(revision),
          () => {
            tools.saved(session.snapshot.saved.document);
            tools.paint();
          },
        );
    }
  }
}

async function publishFile(tools: ToolOptions) {
  const { session, project, id, publishing, capture, changed, saving, current, saved, paint } = tools;
  capture();
  if (!publishing || changed() || saving()) return;
  const result = await publishing.open(session.snapshot.saved.document, {
    richtext: true,
    scope: { projectId: project, storage: "files" },
  });
  if (!current() || !result || result.kind !== "source-applied") return;
  const applied = result.receipt.applied;
  if (applied.documentId !== id || applied.projectId !== project) return;
  capture();
  if (changed() || saving()) return;
  await session.refreshSaved(applied.version);
  if (!current()) return;
  saved(session.snapshot.saved.document);
  paint();
}
