import type { Translate } from "../../shared/i18n/messages.js";
import type { KnowledgeReadDetail } from "../../shared/knowledge/catalog.js";
import { escapeHtml as e } from "../../shared/html.js";
import { codexIcon } from "../core/codex-icons.js";
import {
  localizeAttribute,
  messageAttributes,
  messageHtml,
  setMessageHtml,
  setOpaqueAttribute,
  setOpaqueText,
} from "../i18n/index.js";
import { KnowledgeApiError, knowledgeRequest } from "./api.js";
import { knowledgeDraftHtml } from "./draft-view.js";
import { requireElement } from "../core/dom.js";
import { AsyncViewState } from "../core/async-view-state.js";
import { ModalDialog } from "../ui/modal-dialog.js";
import { renderPanelStatus } from "../ui/panel-status.js";
import { savedSourceUrl } from "../../shared/content-sources/links.js";

/** Reading approved content has no task, model or editor lifetime. Closing always fences late replies. */
export class KnowledgeRecordView {
  private readonly modal = new ModalDialog("workbench-dialog knowledge-panel knowledge-record");
  private readonly dialog = this.modal.element;
  private readonly reads = new AsyncViewState();
  constructor(
    private readonly t: Translate,
    private readonly dismissed: () => void,
  ) {
    this.modal.interceptCancel(() => {
      this.close();
      this.dismissed();
    });
    this.dialog.addEventListener("click", (event) => {
      const target = event.target;
      if (!(target instanceof Element)) return;
      if (target.closest("[data-knowledge-close]")) {
        this.close();
        this.dismissed();
      } else if (target.closest("a[data-wb=route]")) this.close();
    });
  }
  close() {
    const wasOpen = this.dialog.open;
    this.reads.cancel();
    this.modal.close();
    this.dialog.replaceChildren();
    if (wasOpen) this.modal.restoreFocus();
  }
  async open(project: string, id: string) {
    this.close();
    const t = this.t;
    localizeAttribute(this.dialog, "aria-label", "knowledge.recordTitle", undefined, t);
    setMessageHtml(
      this.dialog,
      `<header class="knowledge-heading"><div><h2 data-knowledge-record-title data-i18n-ignore>${messageHtml("knowledge.recordTitle", undefined, t)}</h2><p>${messageHtml("knowledge.recordHint", undefined, t)}</p></div><button type="button" class="wb-button" data-knowledge-close ${messageAttributes("aria-label", "knowledge.close", undefined, t)}>${codexIcon("x")}</button></header><div class="knowledge-scroll" data-knowledge-record-body></div>`,
    );
    const body = requireElement("[data-knowledge-record-body]", this.dialog);
    this.modal.show();
    const read = async () => {
      const request = this.reads.start();
      renderPanelStatus(body, "knowledge.loading", t);
      try {
        const { record, receipt } = await knowledgeRequest<KnowledgeReadDetail>(
          "/records/detail?" + new URLSearchParams({ project, id }),
          "GET",
          undefined,
          request.signal,
        );
        if (!request.isCurrent() || !this.dialog.open) return;
        setOpaqueText(requireElement("[data-knowledge-record-title]", this.dialog), record.draft.title);
        setOpaqueAttribute(this.dialog, "aria-label", record.draft.title);
        const sources = record.sources
          .map((source) => {
            const title = e(source.title),
              url = savedSourceUrl(project, source.id, source.binding?.kind, source.version);
            return `<li>${source.kind === "asset" ? `<a href="${e(url)}" data-wb="route" data-route="${e(url)}" data-i18n-ignore>${title}</a>` : `<span data-i18n-ignore>${title}</span>`}</li>`;
          })
          .join("");
        setMessageHtml(
          body,
          `<article class="knowledge-record-content">${knowledgeDraftHtml(record.draft, t, { title: false, sources: record.sources, compactEvidence: true })}<section class="knowledge-record-sources"><h3>${e(t("knowledge.sources"))}</h3><ul>${sources}</ul></section><details class="knowledge-record-history"><summary>${e(t("knowledge.recordProvenance"))}</summary><p>${e(new Date(record.approvedAt).toLocaleString())}</p><p><code>${e(receipt.version)}</code></p><p>Git · <code>${e(receipt.commit)}</code></p>${record.sources.map((source) => `<p data-i18n-ignore><b>${e(source.title)}</b><br><code>${e(source.version)}</code></p>`).join("")}</details></article>`,
        );
      } catch (error) {
        if (!request.isCurrent() || !this.dialog.open) return;
        const changed = error instanceof KnowledgeApiError && ["sourceChanged", "conflict"].includes(error.code);
        const retry = renderPanelStatus(body, changed ? "knowledge.recordChanged" : "knowledge.recordUnavailable", t, {
          action: {
            label: "knowledge.retry",
            run: () => {
              if (request.isCurrent() && this.dialog.open) void read();
            },
          },
        });
        if (retry) retry.dataset.knowledgeRecordRetry = "";
      }
    };
    await read();
  }
}
