import type { DocumentDetail, DocumentRecord } from "../../shared/documents/contracts.js";
import type { Translate } from "../../shared/i18n/messages.js";
import type { DocumentPublicationActions } from "./action-port.js";
import { documentApi } from "./api.js";
import type { DocumentDialogs } from "./dialogs.js";
import {
  type DocumentEditorSurface,
  type DocumentEditorViewLifetime,
  presentDocumentRevision,
} from "./editor-bindings.js";
import type { DocumentResourceActions } from "./resources.js";
import type { RevisionEditorSession } from "./revision-session.js";

interface RevisionEditorTools {
  t: Translate;
  dialogs: DocumentDialogs;
  resources: DocumentResourceActions;
  publishing: DocumentPublicationActions | null;
  session: RevisionEditorSession;
  view: Pick<DocumentEditorViewLifetime, "host" | "selected">;
  surface: Pick<DocumentEditorSurface, "rich">;
  preview(): boolean;
  write(revision?: string): Promise<void>;
  capture(): void;
  persist(): void;
  paint(): void;
  status(): void;
  saved(record: DocumentRecord): void;
  install(detail: DocumentDetail, edit: boolean): void;
  setPreview(preview: boolean): void;
}

/** Keep modal and resource receipts bound to the revision selection that opened the command. */
export async function runRevisionEditorTool(name: string, tools: RevisionEditorTools) {
  const { session, dialogs, view, resources, publishing } = tools;
  const current = view.selected();
  switch (name) {
    case "import-images":
      return importRevisionImages(tools, current);
    case "properties": {
      tools.capture();
      const properties = await dialogs.properties(session.draft.locale);
      if (!properties || !current()) return;
      view.host!.querySelector<HTMLInputElement>("#documentLocale")!.value = properties.locale;
      tools.capture();
      return;
    }
    case "publishing":
      if (!publishing) return;
      return session.publish(publishing, documentApi.detail, (result) => {
        if (!current()) return;
        if (result.kind === "staged") {
          tools.paint();
          return;
        }
        tools.install(result.detail, !tools.preview());
        tools.saved(result.detail.document);
        view.host?.querySelector<HTMLButtonElement>('[data-doc-action="publishing"]')?.focus({ preventScroll: true });
      });
    case "images":
      return insertRevisionImages(tools, current);
    case "languages":
      await resources.languages(session.detail.document);
      return;
    case "history": {
      const revision = await dialogs.history(session.detail);
      if (!revision || !current()) return;
      session.stageHistory(revision);
      tools.persist();
      tools.paint();
      // Restore with the normal optimistic write, retaining the historical revision.
      await tools.write(revision.id);
      return;
    }
    case "review": {
      const latest = await documentApi.detail(session.id);
      if (!current()) return;
      const keepDraft = await dialogs.review(latest);
      if (!keepDraft || !current()) return;
      session.rebaseDraft(latest);
      tools.persist();
      tools.paint();
    }
  }
}

async function insertRevisionImages(tools: RevisionEditorTools, current: () => boolean) {
  const { session, resources, view, surface } = tools;
  const markdown = await resources.images(session.detail.document);
  if (!markdown || !current() || !view.host) return;
  if (surface.rich) {
    tools.setPreview(false);
    await surface.rich.insertMarkdown(markdown);
    return;
  }
  const source = view.host.querySelector<HTMLTextAreaElement>("#documentSource")!;
  source.setRangeText(markdown, source.selectionStart, source.selectionEnd, "end");
  tools.capture();
  tools.setPreview(false);
  source.focus();
}

async function importRevisionImages(tools: RevisionEditorTools, current: () => boolean) {
  const { session, t, view, dialogs } = tools;
  if (session.operation || session.changed) return;
  session.operation = "images";
  tools.status();
  try {
    const result = await documentApi.importImages(session.id, session.detail.document.revision);
    if (!current()) return;
    // Keep edits made while images were being staged on top of the new resource revision.
    session.rebaseDraft(result.detail);
    tools.persist();
    tools.saved(result.detail.document);
    presentDocumentRevision(view.host, result.detail.document.revision, t);
    tools.setPreview(tools.preview());
    await dialogs.importReport(result.imported, result.issues);
  } catch (error) {
    if (current()) throw error;
  } finally {
    if (current()) {
      session.operation = null;
      tools.status();
    }
  }
}
