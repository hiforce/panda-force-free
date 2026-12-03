import { setMessageHtml } from "../i18n/index.js";
import { creationLoadingFrame } from "./views.js";
import { isModuleNetworkError } from "../core/module-network-error.js";
import type { Translate } from "../../shared/i18n/messages.js";
import type { CreationContext, DocumentCreationPanel } from "./controller.js";
import { LazyRuntime } from "../core/lazy-runtime.js";
import { prepareDocumentModule } from "../documents/module-transfer.js";
import { AsyncViewState } from "../core/async-view-state.js";
import { ModalDialog } from "../ui/modal-dialog.js";
const runtime = new LazyRuntime({
  isTransferFailure: isModuleNetworkError,
  prime: (entry) =>
    prepareDocumentModule(entry ? "/document-creation.bundle.js?retry=1" : "/document-creation.bundle.js"),
  evaluate: (entry) =>
    entry ? import("/document-creation.bundle.js?retry=1") : import("/document-creation.bundle.js"),
});
/** Creation dialogs are optional application code; navigation invalidates a pending open before it can mount. */
export class LazyDocumentCreationPanel {
  private panel: DocumentCreationPanel | null = null;
  private readonly reads = new AsyncViewState();
  private cancelPreparation?: () => void;
  private readonly frame = document.createElement("dialog");
  private readonly modal = new ModalDialog(this.frame);
  constructor(
    private readonly t: Translate,
    private readonly identity: string,
  ) {}
  prepare(cancel?: () => void) {
    this.cancelPendingPreparation();
    this.panel?.close();
    this.cancelPreparation = cancel;
    const read = this.reads.start();
    this.showLoading();
    return () => read.isCurrent() && this.frame.open;
  }

  private showLoading() {
    this.frame.className = "creation-dialog";
    setMessageHtml(this.frame, creationLoadingFrame(this.t));
    if (!this.frame.isConnected) document.body.append(this.frame);
    this.frame.onclick = (event) => {
      if (event.target instanceof Element && event.target.closest("[data-creation-close]")) this.close();
    };
    this.frame.oncancel = (event) => {
      event.preventDefault();
      this.close();
    };
    this.modal.show();
  }

  async open(context: CreationContext) {
    const read = this.reads.start();
    if (!this.panel) this.showLoading();
    try {
      const loaded = await runtime.load();
      if (!read.isCurrent()) return;
      this.cancelPreparation = undefined;
      this.frame.onclick = null;
      this.frame.oncancel = null;
      this.panel ??= new loaded.DocumentCreationPanel(this.t, this.identity, this.frame);
      await this.panel.open(context);
    } catch (error) {
      if (!read.isCurrent()) return;
      if (this.panel) this.panel.close();
      else {
        this.modal.close();
        this.frame.remove();
      }
      throw error;
    }
  }

  private cancelPendingPreparation() {
    const cancel = this.cancelPreparation;
    this.cancelPreparation = undefined;
    cancel?.();
  }

  close() {
    this.reads.cancel();
    this.cancelPendingPreparation();
    this.panel?.close();
    if (!this.panel) {
      this.modal.close();
      this.frame.remove();
    }
  }
}
