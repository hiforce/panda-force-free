import type { Translate } from "../../../shared/i18n/messages.js";
import type { DocumentRecord } from "../../../shared/documents/contracts.js";
import { setMessageHtml } from "../../i18n/index.js";
import { empty } from "../views.js";
import { DocumentModal } from "../modal.js";
import { DocumentDialogs } from "../dialogs.js";
import { documentPreview } from "../preview.js";
import { FileEditorSession } from "./session.js";
import { fileRecovery } from "./recovery.js";
import { fileDocumentApi } from "./api.js";
import { runFileEditorTool } from "./editor-tools.js";
import { DocumentSaveSchedule } from "../drafts.js";
import type { DocumentPublicationActions } from "../action-port.js";
import type { DocumentEditorPort } from "../editor-port.js";
import {
  DocumentEditorSurface,
  DocumentEditorViewLifetime,
  downloadDocumentMarkdown,
  presentDocumentEditorMode,
  presentMarkdownSource,
} from "../editor-bindings.js";
import { bindReaderMore } from "../../ui/reader-toolbar.js";
import {
  presentFileEditorMode,
  presentFileEditorStatus,
  renderFileEditor,
  type FileEditorToolbar,
} from "./editor-view.js";

interface FileDocumentEditorOptions {
  t: Translate;
  identity: string;
  project: string;
  modal: DocumentModal;
  dialogs: DocumentDialogs;
  saved: (record: DocumentRecord) => void;
  error: (error: unknown) => void;
  changedState: () => void;
  publishing?: DocumentPublicationActions;
  toolbar?: FileEditorToolbar;
}

/** This view owns one mounted document. Working generations, command receipts and source versions live in the session. */
export class FileDocumentEditor implements DocumentEditorPort {
  private readonly view = new DocumentEditorViewLifetime();
  private session: FileEditorSession | null = null;
  private readonly surface = new DocumentEditorSurface();
  private readonly autosave = new DocumentSaveSchedule();
  private preview = true;
  private failed = false;
  constructor(private readonly options: FileDocumentEditorOptions) {}

  get id() {
    return this.session?.snapshot.saved.document.id || "";
  }
  get record() {
    return this.session?.snapshot.saved.document || null;
  }
  get changed() {
    return (
      !!this.session && (this.session.dirty || this.session.unsent || this.session.uncertain || this.session.conflict)
    );
  }
  get saving() {
    return !!this.session?.busy || !!this.surface.rich?.uploading;
  }
  get editing() {
    return !!this.session && !this.preview;
  }
  flush() {
    this.session?.persist();
  }
  mount(host: HTMLElement) {
    this.detach();
    const signal = this.view.mount(
      host,
      {
        capture: () => this.capture(),
        save: () => this.act("save"),
        focus: () => this.surface.rich?.focus(),
        action: (name) => this.act(name),
        error: this.options.error,
      },
      this.options.toolbar?.commands,
    );
    if (this.options.toolbar) bindReaderMore(this.options.toolbar.commands, signal);
  }
  detach() {
    this.options.publishing?.close();
    try {
      this.flush();
    } catch (error) {
      this.options.error(error);
    }
    this.autosave.cancel();
    this.view.detach();
    this.options.toolbar?.commands.replaceChildren();
    this.surface.reset();
    this.session?.retire();
    this.session = null;
  }
  async select(id: string) {
    this.options.publishing?.close();
    this.flush();
    this.autosave.cancel();
    const isCurrent = this.view.advance();
    this.surface.reset();
    this.session?.retire();
    this.session = null;
    this.options.toolbar?.commands.replaceChildren();
    if (this.view.host) setMessageHtml(this.view.host, empty(this.options.t, "documents.loading"));
    const api = fileDocumentApi(this.options.project, id);
    const recovery = fileRecovery(this.options.identity, this.options.project, id);
    const changed = this.view.guarded(isCurrent, () => this.status());
    const session = await this.view.read(() => FileEditorSession.open(api, recovery, changed, isCurrent), isCurrent);
    if (!session) return;
    if (!isCurrent() || !this.view.host) return session.retire();
    this.session = session;
    this.failed = false;
    this.preview = true;
    this.draw();
  }
  acceptRename(record: DocumentRecord) {
    if (record.id !== this.id || this.changed || this.saving) return false;
    void this.select(record.id).catch(this.options.error);
    return true;
  }
  beginEditing() {
    this.mode(false, true);
  }
  private capture() {
    if (!this.session || !this.view.host) return;
    if (!this.session.uncertain && !this.session.conflict) this.failed = false;
    const fields = this.surface.fields(this.view.host);
    this.session.update({ ...this.session.working, ...fields, title: fields.title.replace(/[\r\n]+/g, " ") });
    this.surface.title.resize();
    this.queue();
  }
  private queue() {
    const session = this.session;
    const eligible =
      session?.unsent &&
      session.working.title.trim() &&
      !session.conflict &&
      !session.uncertain &&
      !this.surface.rich?.uploading &&
      !this.failed;
    this.autosave.update(1200, eligible ? () => void this.synchronize(session, false).catch(this.options.error) : null);
  }
  private async synchronize(session: FileEditorSession, checkpoint: boolean) {
    if (session.busy || this.surface.rich?.uploading) return;
    this.failed = false;
    try {
      await (checkpoint ? session.save() : session.autosave());
      if (session === this.session) {
        this.options.saved(session.snapshot.saved.document);
        this.status();
      }
    } catch (error) {
      if (session !== this.session) return;
      this.failed = true;
      this.status();
      throw error;
    } finally {
      if (session === this.session) this.queue();
    }
  }
  private draw() {
    if (!this.view.host || !this.session) return;
    const isRendered = this.view.rendered();
    this.surface.reset();
    const session = this.session,
      api = fileDocumentApi(this.options.project, this.id);
    renderFileEditor(this.view.host, this.options.t, session, !!this.options.publishing, this.options.toolbar);
    if (session.working.body) {
      this.surface.mount(
        this.view.host,
        {
          body: session.working.body,
          content: session.working.content,
          imageUrl: api.imageUrl,
          editable: false,
          t: this.options.t,
          changed: () => {
            try {
              this.capture();
            } catch (error) {
              this.options.error(error);
            }
          },
          error: this.options.error,
          ready: () => this.status(),
          upload: api.upload,
          link: (current) => this.options.dialogs.link(current),
        },
        isRendered,
      );
    }
    this.mode(this.preview);
    this.status();
  }
  private mode(preview: boolean, focus = false) {
    if (!this.view.host || !this.session) return;
    this.preview = preview;
    const { host } = this.view;
    const session = this.session;
    presentDocumentEditorMode(host, preview, this.options.t);
    this.surface.rich?.setEditable(!preview);
    if (focus && !preview) this.surface.rich?.focus();
    if (!session.working.body)
      presentMarkdownSource(host, preview, () =>
        documentPreview(
          session.working.content,
          session.snapshot.saved.engine,
          session.working.resources,
          fileDocumentApi(this.options.project, this.id).imageUrl,
        ),
      );
    presentFileEditorMode(host, this.options.t, preview, this.options.toolbar);
    this.status();
  }
  private status() {
    const s = this.session;
    if (!s || !this.view.host) return;
    presentFileEditorStatus(this.view.host, this.options.t, s, {
      changed: this.changed,
      failed: this.failed,
      insertReady: this.surface.rich?.ready === true && this.editing,
      saving: this.saving,
      toolbar: this.options.toolbar,
    });
    this.options.changedState();
  }
  private async act(name: string) {
    const s = this.session;
    if (!s) return;
    if (name === "edit") return this.beginEditing();
    if (name === "preview") {
      this.capture();
      const restoreFocus = !!this.options.toolbar?.commands.contains(document.activeElement);
      this.mode(true);
      if (restoreFocus) this.options.toolbar?.commands.querySelector<HTMLElement>('[data-doc-action="edit"]')?.focus();
      return;
    }
    if (name === "insert-content") {
      this.surface.rich?.openInsertMenu(
        (this.options.toolbar?.commands ?? this.view.host)!.querySelector<HTMLElement>(
          '[data-doc-action="insert-content"]',
        )!,
      );
      return;
    }
    if (name === "save" || name === "retry") {
      this.capture();
      return this.synchronize(s, name === "save");
    }
    if (name === "export") {
      downloadDocumentMarkdown(s.working.title, s.working.content);
      return;
    }
    const { t, project, modal, dialogs, publishing, saved, error } = this.options;
    return runFileEditorTool(name, {
      t,
      project,
      modal,
      dialogs,
      publishing,
      saved,
      error,
      id: this.id,
      view: this.view,
      session: s,
      current: () => this.session === s,
      changed: () => this.changed,
      saving: () => this.saving,
      capture: () => this.capture(),
      paint: () => this.draw(),
      discarded: () => {
        this.failed = false;
        this.draw();
      },
    });
  }
}
