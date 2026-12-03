import type { Translate } from "../../shared/i18n/messages.js";
import type { KnowledgePanelContext } from "./views.js";
import { LazyRuntime, RuntimeLoadError } from "../core/lazy-runtime.js";
import { isModuleNetworkError } from "../core/module-network-error.js";
import { localizeAttribute, messageAttributes, messageHtml, setMessageHtml } from "../i18n/index.js";
import { codexIcon } from "../core/codex-icons.js";
import { requireElement } from "../core/dom.js";
import { AsyncViewState } from "../core/async-view-state.js";
import { ModalDialog } from "../ui/modal-dialog.js";
import { renderPanelStatus } from "../ui/panel-status.js";

type Runtime = typeof import("./runtime.js");
const runtime = new LazyRuntime<Runtime>({
  prime: async () => {},
  isTransferFailure: isModuleNetworkError,
  evaluate: (entry) => (entry ? import("/knowledge.bundle.js?retry=1") : import("/knowledge.bundle.js")),
});

/** A visible, closable loading state owns late imports; leaving never opens a hidden knowledge dialog. */
class LazyKnowledgeView<Args extends unknown[]> {
  private readonly reads = new AsyncViewState();
  private view: { open(...args: Args): Promise<void>; close(): void } | null = null;
  private modal: ModalDialog | null = null;
  private previous: Element | null = null;
  constructor(
    private readonly t: Translate,
    private readonly create: (module: Runtime) => NonNullable<LazyKnowledgeView<Args>["view"]>,
    private readonly dismissed: () => void = () => {},
    private readonly title: "knowledge.title" | "knowledge.recordTitle" = "knowledge.title",
  ) {}
  close() {
    this.reads.cancel();
    this.view?.close();
    this.hideLoading();
  }

  private hideLoading() {
    if (!this.modal?.element.open) return;
    this.modal.close();
    this.modal.element.replaceChildren();
    this.modal.restoreFocus();
  }

  private showLoading() {
    if (!this.modal) {
      this.modal = new ModalDialog("workbench-dialog knowledge-panel");
      const dismiss = () => {
        this.close();
        this.dismissed();
      };
      this.modal.interceptCancel(dismiss);
      this.modal.element.onclick = (event) => {
        if (event.target instanceof Element && event.target.closest("[data-knowledge-close]")) dismiss();
      };
    }
    const dialog = this.modal.element;
    localizeAttribute(dialog, "aria-label", this.title, undefined, this.t);
    setMessageHtml(
      dialog,
      `<header class="knowledge-heading"><h2>${messageHtml(this.title, undefined, this.t)}</h2><button type="button" class="wb-button" data-knowledge-close ${messageAttributes("aria-label", "knowledge.close", undefined, this.t)}>${codexIcon("x")}</button></header><div class="knowledge-scroll" data-knowledge-loading></div>`,
    );
    const target = requireElement("[data-knowledge-loading]", dialog);
    renderPanelStatus(target, "knowledge.loading", this.t);
    this.modal.show({ returnFocus: this.previous });
    return target;
  }

  async open(...args: Args) {
    this.close();
    const read = this.reads.start();
    this.previous = document.activeElement;
    const loading = !this.view ? this.showLoading() : null;
    try {
      if (!this.view) {
        const module = await runtime.load();
        if (!read.isCurrent()) return;
        this.hideLoading();
        this.view = this.create(module);
      }
      await this.view.open(...args);
    } catch (error) {
      if (!read.isCurrent()) return;
      this.view?.close();
      const retryable = error instanceof RuntimeLoadError && error.retryable;
      const target = loading?.isConnected ? loading : this.showLoading();
      renderPanelStatus(target, "knowledge.unavailable", this.t, {
        action: {
          label: retryable ? "common.retry" : "common.reloadWorkspace",
          run: () => {
            if (!read.isCurrent()) return;
            if (retryable) void this.open(...args);
            else location.reload();
          },
        },
      });
    }
  }
}

export class KnowledgePanel extends LazyKnowledgeView<[KnowledgePanelContext]> {
  constructor(t: Translate, identity: string) {
    super(t, (module) => new module.KnowledgePanel(t, identity));
  }
}
export class KnowledgeRecordView extends LazyKnowledgeView<[string, string]> {
  constructor(t: Translate, dismissed: () => void) {
    super(t, (module) => new module.KnowledgeRecordView(t, dismissed), dismissed, "knowledge.recordTitle");
  }
}
