import type { Translate } from "../../../shared/i18n/messages.js";
import { errorText, setMessageHtml } from "../../i18n/index.js";
import { DocumentApiError } from "../../documents/api.js";
import type { DocumentDialogs } from "../../documents/dialogs.js";
import { RichDocumentSurface } from "../../documents/rich-surface.js";
import { PluginApiError } from "../../plugins/api.js";
import { templateAuthoringApi as api } from "./api.js";
import { TemplateCaptureQueue } from "./capture.js";
import { fieldValue, readMetadata } from "./fields.js";
import type { TemplateAuthoringSession } from "./session.js";
import { TemplateStructureFields } from "./structure.js";
import { templateEditorFrame } from "./views.js";

/** Each mount owns its draft capture and rich-editor callbacks until the form is replaced or closed. */
export class TemplateEditingSurface {
  private readonly structure: TemplateStructureFields;
  private rich?: RichDocumentSurface;
  private disposed = false;
  private busy = false;
  private readonly capture = new TemplateCaptureQueue(
    () => this.captureDraft(),
    () => this.status(),
  );

  constructor(
    private readonly dialog: HTMLDialogElement,
    private readonly t: Translate,
    private readonly session: TemplateAuthoringSession,
    links: Pick<DocumentDialogs, "link">,
  ) {
    setMessageHtml(dialog, templateEditorFrame(t, session.working));
    this.panel(window.matchMedia("(min-width:761px)").matches);
    const form = this.get<HTMLFormElement>("[data-authoring-form]");
    this.structure = new TemplateStructureFields(
      form,
      t,
      () => this.schedule(),
      (token) => this.insert(token),
    );
    this.structure.mount(session.working);
    form.oninput = form.onchange = () => this.schedule();
    form.onsubmit = (event) => event.preventDefault();
    this.rich = new RichDocumentSurface(this.get("[data-authoring-editor]"), {
      body: session.working.body,
      content: "",
      toolbarHost: this.get("[data-authoring-toolbar]"),
      editable: true,
      t,
      imageUrl: (id) =>
        "/api/template-drafts/images/content?" + new URLSearchParams({ draft: session.saved.draft.id, id }),
      changed: () => this.schedule(),
      ready: () => this.status(),
      error: (error) => this.report(error),
      link: (current) => (this.disposed ? Promise.resolve(null) : links.link(current)),
      upload: (file) => this.upload(file),
    });
    this.status();
  }

  get pending() {
    return this.capture.pending;
  }

  get uploading() {
    return Boolean(this.rich?.uploading);
  }

  flush() {
    return this.capture.flush();
  }

  dispose() {
    this.disposed = true;
    this.capture.clear();
    this.structure.destroy();
    this.rich?.destroy();
  }

  setBusy(busy: boolean) {
    this.busy = busy;
    this.status();
  }

  panel(force?: boolean) {
    const layout = this.get("[data-authoring-layout]");
    const open = force ?? layout.dataset.panel !== "true";
    layout.dataset.panel = String(open);
    this.get('[data-authoring-action="settings"]').setAttribute("aria-expanded", String(open));
  }

  notice(text: string, failed = false) {
    if (this.disposed) return;
    const node = this.get("[data-authoring-notice]");
    node.hidden = !text;
    node.textContent = text;
    node.dataset.error = String(failed);
  }

  report(error: unknown) {
    this.notice(
      errorText(
        error instanceof PluginApiError || error instanceof DocumentApiError ? error.payload : null,
        this.t,
        "plugins.packageUnavailable",
      ),
      true,
    );
  }

  valid() {
    const form = this.get<HTMLFormElement>("[data-authoring-form]");
    if (form.checkValidity()) return true;
    this.panel(true);
    let parent = form.querySelector(":invalid")?.parentElement;
    while (parent && parent !== form) {
      if (parent instanceof HTMLDetailsElement) parent.open = true;
      parent = parent.parentElement;
    }
    form.reportValidity();
    return false;
  }

  private get<T extends HTMLElement>(selector: string) {
    return this.dialog.querySelector<T>(selector)!;
  }

  private schedule() {
    if (!this.disposed) this.capture.schedule();
  }

  private insert(token: string) {
    this.panel(false);
    void this.rich
      ?.insertMarkdown(token)
      .then(() => this.flush())
      .catch((error) => this.report(error));
  }

  private async upload(file: File) {
    const { session } = this;
    if (this.disposed) throw new PluginApiError(409, { messageId: "templates.draftConflict" });
    const image = await api.image(session.saved.draft.id, file);
    if (this.disposed) throw new PluginApiError(409, { messageId: "templates.draftConflict" });
    session.update({
      ...session.working,
      images: [...session.working.images.filter((prior) => prior.id !== image.id), image],
    });
    session.persist();
    return {
      id: image.id,
      documentId: session.saved.draft.id,
      name: file.name,
      mime: image.mediaType,
      digest: image.sha256,
      size: image.bytes,
      width: image.width,
      height: image.height,
      alt: "",
      createdAt: Date.now(),
    };
  }

  private captureDraft() {
    if (this.disposed) return false;
    const { session } = this;
    try {
      const definition = readMetadata(this.get("[data-authoring-form]"), session.working);
      session.update({
        ...definition,
        ...this.structure.read(),
        instructions: fieldValue(this.dialog, "instructions"),
        body: this.rich?.snapshot().body || session.working.body,
      });
      session.persist();
      this.status();
      return true;
    } catch (error) {
      this.report(error);
      return false;
    }
  }

  private status() {
    if (this.disposed) return;
    const { session, rich } = this;
    const busy = this.busy || session.busy;
    this.get("[data-authoring-status]").textContent = this.t(
      session.recoveryFailed
        ? "templates.recoveryUnavailable"
        : session.conflict
          ? "templates.draftConflict"
          : session.pending && !busy
            ? "templates.saveUncertain"
            : busy
              ? "documents.draftPending"
              : this.pending
                ? "templates.editingDraft"
                : session.dirty
                  ? "templates.savedInBrowser"
                  : "templates.draftSaved",
    );
    this.get("[data-authoring-generation]").textContent = this.t("documents.revision", {
      number: session.saved.draft.revision,
    });
    this.get("[data-authoring-conflict]").hidden = !session.conflict;
    for (const button of this.dialog.querySelectorAll<HTMLButtonElement>("[data-authoring-action]")) {
      const action = button.dataset.authoringAction;
      button.disabled = action === "close" || action === "settings" ? false : busy || this.uploading || !rich?.ready;
      if (action === "save") {
        button.disabled ||= session.conflict || !(session.changed || this.pending);
        button.textContent = this.t(session.pending ? "templates.retrySave" : "templates.saveDraft");
      }
      if (action === "publish") button.disabled ||= session.changed || this.pending;
    }
    this.dialog.setAttribute("aria-busy", String(busy));
  }
}
