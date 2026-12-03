import type { Translate } from "../../shared/i18n/messages.js";
import type { DocumentDetail, DocumentRecord } from "../../shared/documents/contracts.js";
import { setMessageHtml } from "../i18n/index.js";
import { documentApi, DocumentApiError } from "./api.js";
import type { DocumentDrafts } from "./drafts.js";
import { RevisionEditorSession } from "./revision-session.js";
import { DocumentDialogs } from "./dialogs.js";
import { editor, empty } from "./views.js";
import type { DocumentResourceActions } from "./resources.js";
import { documentPreview } from "./preview.js";
import type { DocumentPublicationActions } from "./action-port.js";
import type { DocumentEditorPort } from "./editor-port.js";
import {
  DocumentEditorSurface,
  DocumentEditorViewLifetime,
  downloadDocumentMarkdown,
  presentDocumentEditorMode,
  presentDocumentPreviewButton,
  presentDocumentRevision,
  presentMarkdownSource,
} from "./editor-bindings.js";
import {
  mountRevisionEditorSurface,
  presentRevisionDraftFields,
  presentRevisionEditorStatus,
} from "./revision-editor-view.js";
import { runRevisionEditorTool } from "./revision-editor-tools.js";
export type { DocumentPublicationActions } from "./action-port.js";

interface RevisionEditorOptions {
  t: Translate;
  drafts: DocumentDrafts;
  dialogs: DocumentDialogs;
  saved(record: DocumentRecord): void;
  error(error: unknown): void;
  resources: DocumentResourceActions;
  publishing: DocumentPublicationActions | null;
  authoring?: boolean;
  autosave?: boolean;
  stateChanged?(): void;
}

/** Editing owns one revision base; asynchronous reads and writes cannot replace a newer selection. */
export class DocumentEditor implements DocumentEditorPort {
  private readonly view = new DocumentEditorViewLifetime();
  private session: RevisionEditorSession | null = null;
  private preview = false;
  private readonly surface = new DocumentEditorSurface();
  constructor(private readonly options: RevisionEditorOptions) {}

  private get detail() {
    return this.session?.detail;
  }
  private get draft() {
    return this.session?.draft;
  }
  private get operation() {
    return this.session?.operation;
  }
  private get busy() {
    return !!this.operation;
  }
  get id() {
    return this.session?.id || "";
  }
  get record() {
    return this.detail?.document || null;
  }
  get changed() {
    return !!this.session?.changed;
  }
  get saving() {
    return this.busy || !!this.surface.rich?.uploading;
  }
  get editing() {
    return !!this.draft?.body && !this.preview;
  }
  beginEditing() {
    this.showPreview(false, true);
  }
  /** A confirmed title-only application operation advances metadata without rebuilding the rich editor. */
  acceptRename(record: DocumentRecord) {
    if (this.saving || !this.session?.acceptRename(record)) return false;
    const title = this.view.host?.querySelector<HTMLInputElement | HTMLTextAreaElement>("#documentTitle");
    if (title) {
      title.value = record.title;
      this.surface.title.resize();
    }
    presentDocumentRevision(this.view.host, record.revision, this.options.t);
    this.flush();
    this.status();
    return true;
  }
  mount(host: HTMLElement) {
    this.detach();
    setMessageHtml(host, empty(this.options.t, "documents.selectDocument"));
    this.view.mount(host, {
      capture: () => this.capture(),
      save: () => this.save(),
      focus: () => this.surface.rich?.focus(),
      action: (name) => this.action(name),
      error: this.options.error,
    });
  }
  detach() {
    this.options.publishing?.close();
    this.flush();
    this.view.detach();
    this.session?.close();
    this.surface.reset();
    this.session = null;
  }
  flush() {
    this.session?.persist();
  }
  private capture() {
    const session = this.session;
    if (!this.view.host || !session) return;
    if (this.view.host.querySelector<HTMLTextAreaElement>("textarea#documentTitle")?.value !== this.surface.title.value)
      this.surface.title.resize();
    session.update({ ...this.surface.fields(this.view.host), updatedAt: Date.now() });
    this.status();
    session.scheduleRecovery();
    this.queueSave();
  }
  private queueSave() {
    this.session?.scheduleAutosave(
      !!this.options.autosave,
      !!this.surface.rich?.uploading,
      () => void this.save().catch(this.options.error),
    );
  }
  async select(id: string, spaceId?: string) {
    this.options.publishing?.close();
    this.flush();
    const isCurrent = this.view.advance();
    this.session?.close();
    this.surface.reset();
    this.session = null;
    if (this.view.host) setMessageHtml(this.view.host, empty(this.options.t, "documents.loading"));
    try {
      const detail = await documentApi.detail(id);
      if (!isCurrent() || !this.view.host) return;
      if (spaceId && detail.document.spaceId !== spaceId)
        throw new DocumentApiError(404, { messageId: "documents.notFound" });
      this.install(detail);
    } catch (error) {
      if (isCurrent()) {
        if (this.view.host) setMessageHtml(this.view.host, empty(this.options.t, "documents.notFound"));
        this.options.error(error);
      }
    }
  }
  install(detail: DocumentDetail, edit = false) {
    this.flush();
    this.view.advance();
    this.session?.close();
    this.surface.reset();
    this.session = new RevisionEditorSession(detail, this.options.drafts);
    this.preview = !!(this.options.authoring && !edit && this.session.draft.body);
    this.draw();
  }
  private draw() {
    const { host } = this.view;
    const session = this.session;
    if (!host || !session) return;
    const isRendered = this.view.rendered();
    this.surface.reset();
    setMessageHtml(
      host,
      editor(this.options.t, session.detail, session.draft, {
        publishing: !!this.options.publishing,
        authoring: this.options.authoring,
      }),
    );
    if (session.draft.body) {
      try {
        mountRevisionEditorSurface({
          host,
          surface: this.surface,
          session,
          dialogs: this.options.dialogs,
          editable: !this.preview,
          t: this.options.t,
          current: isRendered,
          ready: () => {
            this.status();
            this.queueSave();
          },
          changed: () => this.capture(),
          error: this.options.error,
        });
      } catch (error) {
        this.options.error(error);
      }
    }
    this.status();
    this.showPreview(this.preview);
  }
  private status() {
    if (this.view.host && this.session)
      presentRevisionEditorStatus(this.view.host, this.options.t, {
        session: this.session,
        stateChanged: this.options.stateChanged,
        editing: this.editing,
        rich: this.surface.rich,
      });
  }
  private showPreview(show: boolean, focus = false) {
    if (!this.view.host || !this.draft) return;
    this.preview = show;
    const { host } = this.view;
    const draft = this.draft;
    if (draft.body) {
      this.surface.rich?.setEditable(!show);
      presentDocumentEditorMode(host, show, this.options.t);
      if (!show) this.surface.title.resize();
      presentDocumentPreviewButton(host, show, this.options.t);
    } else {
      presentMarkdownSource(host, show, () =>
        documentPreview(draft.content, this.detail?.engine, this.detail?.revision.resources),
      );
    }
    for (const name of ["edit", "preview"])
      this.view.host
        .querySelector(`[data-doc-action="${name}"]`)
        ?.setAttribute("aria-pressed", String((name === "preview") === show));
    if (draft.body) {
      if (focus && !show) this.surface.rich?.focus();
      this.status();
    }
  }
  private async save(restoreRevisionId?: string) {
    const session = this.session;
    if (this.busy || !session) return;
    this.capture();
    if (this.surface.rich?.uploading) return;
    await session.save(documentApi, restoreRevisionId, {
      changed: () => this.status(),
      saved: ({ document }) => {
        presentRevisionDraftFields(this.view.host, session.draft, () => this.surface.title.resize());
        this.flush();
        this.options.saved(document);
        presentDocumentRevision(this.view.host, document.revision, this.options.t);
      },
      error: (reason) => this.options.error(reason),
      settled: () => {
        this.status();
        this.queueSave();
      },
    });
  }
  private async action(name: string) {
    const session = this.session;
    if (!session) return;
    if (name === "insert-content" && this.surface.rich && this.editing && this.view.host) {
      this.surface.rich.openInsertMenu(
        this.view.host.querySelector<HTMLElement>('[data-doc-action="insert-content"]')!,
      );
      return;
    }
    if (name === "edit" || name === "preview") {
      if (name === "preview" && session.draft.body && this.view.host) {
        this.capture();
        const active = document.activeElement;
        if (active instanceof HTMLElement && this.view.host.contains(active)) active.blur();
      }
      this.showPreview(name === "preview", name === "edit");
      if (name === "preview" && this.options.autosave) return this.save();
      return;
    }
    if (name === "export") {
      this.capture();
      downloadDocumentMarkdown(session.draft.title, session.draft.content);
      return;
    }
    if (name === "save") return this.save();
    if (this.busy) return;
    const { t, dialogs, resources, publishing, saved } = this.options;
    return runRevisionEditorTool(name, {
      t,
      dialogs,
      resources,
      publishing,
      saved,
      session,
      view: this.view,
      surface: this.surface,
      preview: () => this.preview,
      write: (revision) => this.save(revision),
      capture: () => this.capture(),
      persist: () => this.flush(),
      paint: () => this.draw(),
      status: () => this.status(),
      install: (detail, edit) => this.install(detail, edit),
      setPreview: (preview) => this.showPreview(preview),
    });
  }
}
