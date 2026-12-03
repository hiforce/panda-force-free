import type { Translate } from "../../../shared/i18n/messages.js";
import type { TemplateDraftDetail } from "../../../shared/templates/authoring/contracts.js";
import { escapeHtml as e } from "../../../shared/html.js";
import { DocumentDialogs } from "../../documents/dialogs.js";
import { DocumentModal } from "../../documents/modal.js";
import { ModalDialog } from "../../ui/modal-dialog.js";
import { templateAuthoringApi as api } from "./api.js";
import { TemplateEditingSurface } from "./editing-surface.js";
import { reviewTemplateVersion } from "./publish.js";
import { templateRecoveries } from "./recovery.js";
import { TemplateAuthoringSession } from "./session.js";

interface TemplateEditorOpening {
  session: TemplateAuthoringSession;
  surface: TemplateEditingSurface;
  busy: boolean;
}

type TemplateCommand = "save" | "publish" | "reload";

/** The dialog coordinates edit openings and the commands that may outlive them. */
export class DocumentTemplateEditor {
  private readonly shell = new ModalDialog("template-authoring-dialog", { id: "templateAuthoringEditor" });
  private readonly modal: DocumentModal;
  private readonly links: DocumentDialogs;
  private readonly recovery: ReturnType<typeof templateRecoveries>;
  private active?: TemplateEditorOpening;
  private readonly leaving = () => {
    if (this.shell.element.open) this.active?.surface.flush();
  };
  private readonly visibility = () => {
    if (document.visibilityState === "hidden") this.leaving();
  };

  constructor(
    private readonly t: Translate,
    identity: string,
    private readonly changed: () => void,
  ) {
    this.shell.element.setAttribute("aria-labelledby", "templateAuthoringTitle");
    this.modal = new DocumentModal(t, "templateAuthoringForm");
    this.links = new DocumentDialogs(t, this.modal);
    this.recovery = templateRecoveries(identity);
    this.shell.interceptCancel(() => this.close());
    this.shell.element.onclick = (event) => {
      const target = event.target;
      const button = target instanceof Element ? target.closest<HTMLButtonElement>("[data-authoring-action]") : null;
      const opening = this.active;
      if (!button || button.disabled || !opening) return;
      const action = button.dataset.authoringAction;
      if (action === "close") this.close();
      else if (action === "settings") opening.surface.panel();
      else if (action === "save" || action === "reload" || action === "publish") void this.run(opening, action);
    };
  }

  open(detail: TemplateDraftDetail) {
    if (!this.close()) return;
    const previous = document.activeElement;
    const session = new TemplateAuthoringSession(detail, api, this.recovery(detail.draft.id));
    this.active = { session, surface: this.mount(session), busy: false };
    this.shell.show({ returnFocus: previous instanceof HTMLElement ? previous : null });
    window.addEventListener("pagehide", this.leaving);
    document.addEventListener("visibilitychange", this.visibility);
  }

  close(force = false) {
    const opening = this.active;
    if (opening) {
      if (!opening.surface.flush() && !force) return false;
      if (!opening.session.persist() && opening.session.changed && !force) {
        opening.surface.notice(this.t("templates.recoveryUnavailable"), true);
        return false;
      }
    }
    this.active = undefined;
    window.removeEventListener("pagehide", this.leaving);
    document.removeEventListener("visibilitychange", this.visibility);
    this.modal.close();
    opening?.surface.dispose();
    this.shell.close();
    this.shell.element.replaceChildren();
    this.shell.restoreFocus();
    return true;
  }

  private mount(session: TemplateAuthoringSession) {
    return new TemplateEditingSurface(this.shell.element, this.t, session, this.links);
  }

  private async run(opening: TemplateEditorOpening, action: TemplateCommand) {
    if (opening.busy) return;
    opening.busy = true;
    opening.surface.notice("");
    opening.surface.setBusy(true);
    try {
      if (!opening.surface.flush()) return;
      if (action !== "reload" && !opening.surface.valid()) return;
      if (action === "save") await opening.session.save();
      else if (action === "publish") await this.publish(opening);
      else await this.reload(opening);
    } catch (error) {
      if (this.active === opening) opening.surface.report(error);
    } finally {
      if (this.active === opening) {
        opening.busy = false;
        opening.surface.setBusy(false);
      }
    }
  }

  private async publish(opening: TemplateEditorOpening) {
    const draft = opening.session.saved.draft;
    const canReview = () =>
      this.active === opening &&
      opening.session.saved.draft === draft &&
      !opening.session.changed &&
      !opening.surface.pending &&
      !opening.surface.uploading;
    if (!canReview()) return;
    const published = await reviewTemplateVersion(this.t, this.modal, draft, canReview, this.changed);
    if (published && this.active === opening) opening.surface.notice(this.t("templates.versionPublished"));
  }

  private async reload(opening: TemplateEditorOpening) {
    const confirmed = await this.modal.form(
      this.t("templates.reloadSaved"),
      `<p>${e(this.t("templates.reloadSavedHint"))}</p>`,
      this.t("templates.reloadSaved"),
      async () => {
        const generation = this.modal.generation;
        const surface = opening.surface;
        try {
          return await opening.session.reload(() => this.active === opening && generation === this.modal.generation);
        } finally {
          if (this.active === opening && opening.surface === surface) surface.setBusy(opening.busy);
        }
      },
      { tone: "danger" },
    );
    if (!confirmed || this.active !== opening) return;
    opening.surface.dispose();
    opening.surface = this.mount(opening.session);
    opening.surface.setBusy(opening.busy);
  }
}
