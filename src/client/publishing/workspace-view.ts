import type { Translate } from "../../shared/i18n/messages.js";
import type { ChannelTemplateDescriptor } from "../../shared/presentation/templates.js";
import { templateReference } from "../../shared/presentation/templates.js";
import type { ProofreadingSuggestion, PublicationFormat } from "../../shared/publishing/content.js";
import { publicationFormatCapabilities } from "../../shared/publishing/format-capabilities.js";
import type { VariantDetail, VariantSummary } from "../../shared/publishing/variants.js";
import { localizeText, setMessageHtml } from "../i18n/index.js";
import { ModalDialog } from "../ui/modal-dialog.js";
import { renderVariantPreview } from "./preview.js";
import { templateChoices, templateOptions } from "./templates.js";
import { historyOptions, issueList, proofreadingView, publishingFrame } from "./views.js";

interface PublishingPresentation {
  busy: boolean;
  detail: VariantDetail | null;
  versions: VariantSummary[];
  templates: ChannelTemplateDescriptor[];
}

interface PublishingViewActions {
  close(): void;
  selectionChanged(): void;
  run(action: string, postIndex?: number): void;
}

export class PublishingWorkspaceView {
  private readonly dialog = new ModalDialog("publishing-dialog", { id: "publishingDialog" });

  constructor(
    private readonly t: Translate,
    actions: PublishingViewActions,
  ) {
    this.dialog.interceptCancel(() => actions.close());
    this.dialog.element.addEventListener("click", (event) => {
      const button =
        event.target instanceof Element ? event.target.closest<HTMLButtonElement>("button[data-pub-action]") : null;
      if (!button || button.disabled) return;
      const action = button.dataset.pubAction!;
      if (action === "settings") this.collapseSettings(this.get(".publishing-settings").dataset.collapsed !== "true");
      else if (action === "close") actions.close();
      else actions.run(action, action === "copy-post" ? Number(button.dataset.index) : undefined);
    });
    this.dialog.element.addEventListener("change", (event) => {
      if (!(event.target instanceof Element)) return;
      if (event.target.id === "publicationHistory") actions.run("history");
      if (["publicationFormat", "publicationTemplate"].includes(event.target.id)) actions.selectionChanged();
    });
  }

  open(title: string, richtext: boolean) {
    setMessageHtml(this.dialog.element, publishingFrame(this.t, title));
    this.get(".publishing-proofread-link").hidden = richtext;
    this.dialog.show();
  }

  close() {
    this.dialog.close();
    this.dialog.restoreFocus();
  }

  status(text: string, error = false) {
    const target = this.get("#publicationStatus");
    target.textContent = text;
    target.dataset.error = String(error);
  }

  clearStatus(expected: string) {
    if (this.get("#publicationStatus").textContent === expected) this.status("");
  }

  selectedTemplate() {
    return {
      format: this.get<HTMLSelectElement>("#publicationFormat").value as PublicationFormat,
      reference: this.get<HTMLSelectElement>("#publicationTemplate").value,
    };
  }

  selectedVersion() {
    return this.get<HTMLSelectElement>("#publicationHistory").value;
  }

  selectedSuggestions() {
    return [...this.dialog.element.querySelectorAll<HTMLInputElement>("[data-suggestion]:checked")].map(
      (item) => item.dataset.suggestion!,
    );
  }

  acceptedIssues() {
    return [...this.dialog.element.querySelectorAll<HTMLInputElement>("[data-issue]:checked")].map(
      (item) => item.dataset.issue!,
    );
  }

  controls({ templates, detail, busy }: PublishingPresentation) {
    const dialog = this.dialog.element;
    for (const input of dialog.querySelectorAll<HTMLButtonElement | HTMLSelectElement | HTMLInputElement>(
      'button,select,input[type="checkbox"]',
    )) {
      if (input.dataset.pubAction !== "close") input.disabled = busy;
    }
    const { format, reference } = this.selectedTemplate();
    this.get<HTMLButtonElement>('[data-pub-action="prepare"]').disabled =
      busy || !templates.some((item) => templateReference(item) === reference && item.formats.includes(format));
    const review = this.get<HTMLButtonElement>('[data-pub-action="review"]');
    const publish = this.get<HTMLButtonElement>('[data-pub-action="publish"]');
    const blocked = !detail || detail.stale || detail.variant.issues.some((issue) => issue.severity === "blocking");
    publish.hidden = !detail || !publicationFormatCapabilities(detail.variant.format)?.delivery;
    publish.disabled = busy || blocked || !detail?.review;
    review.disabled = busy || blocked || Boolean(detail?.review);
    localizeText(review, detail?.review ? "publishing.reviewed" : "publishing.markReviewed", undefined, this.t);
  }

  renderTemplates(presentation: PublishingPresentation, selected?: string) {
    const { format, reference } = this.selectedTemplate();
    const compatible = presentation.templates.filter((item) => item.formats.includes(format));
    const first = compatible[0];
    const active =
      selected ??
      (compatible.some((item) => templateReference(item) === reference)
        ? reference
        : first
          ? templateReference(first)
          : "");
    setMessageHtml(this.get("#publicationTemplate"), templateOptions(this.t, compatible, active));
    templateChoices(this.dialog.element, this.t, compatible, active);
    this.get("#publicationTemplateHint").textContent = this.t(
      publicationFormatCapabilities(format)?.representation === "text"
        ? "publishing.templateTextOnly"
        : "publishing.templateVersionHint",
    );
    this.controls(presentation);
  }

  renderHistory({ versions, detail }: PublishingPresentation) {
    setMessageHtml(this.get("#publicationHistory"), historyOptions(this.t, versions, detail?.variant.id || ""));
  }

  showPreview(presentation: PublishingPresentation, imageUrl?: (id: string) => string) {
    const detail = presentation.detail;
    if (!detail) return;
    const { variant } = detail;
    this.get("#publicationProofread").hidden = true;
    const preview = this.get("#publicationPreview");
    preview.hidden = false;
    this.get<HTMLSelectElement>("#publicationFormat").value = variant.format;
    this.renderTemplates(presentation, variant.templateId + "@" + variant.templateVersion);
    const status = this.get("#publicationVersionState");
    localizeText(
      status,
      detail.stale ? "publishing.staleNotice" : detail.review ? "publishing.reviewed" : "publishing.draftNotice",
      undefined,
      this.t,
    );
    status.dataset.stale = String(detail.stale);
    setMessageHtml(this.get("#publicationIssues"), issueList(this.t, detail));
    renderVariantPreview(preview, detail, this.t, imageUrl);
    this.get("#publicationActions").hidden = false;
    this.renderHistory(presentation);
    if (window.matchMedia("(max-width: 700px)").matches) this.collapseSettings(true);
    this.controls(presentation);
  }

  showSuggestions(suggestions: ProofreadingSuggestion[]) {
    this.get("#publicationPreview").hidden = true;
    this.get("#publicationActions").hidden = true;
    this.get("#publicationIssues").replaceChildren();
    this.get("#publicationVersionState").replaceChildren();
    const target = this.get("#publicationProofread");
    target.hidden = false;
    setMessageHtml(target, proofreadingView(this.t, suggestions));
  }

  private collapseSettings(collapsed: boolean) {
    this.get(".publishing-settings").dataset.collapsed = String(collapsed);
    this.get('[data-pub-action="settings"]').setAttribute("aria-expanded", String(!collapsed));
  }

  private get<T extends HTMLElement = HTMLElement>(selector: string) {
    return this.dialog.element.querySelector<T>(selector)!;
  }
}
