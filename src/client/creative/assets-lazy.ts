import type { Translate } from "../../shared/i18n/messages.js";
import type { CreativeAsset, CreativeAssetKind } from "../../shared/creative/assets.js";
import type { CreativeAssetsPanel } from "./assets-panel.js";
import { LazyRuntime } from "../core/lazy-runtime.js";
import { prepareDocumentModule } from "../documents/module-transfer.js";
import { isModuleNetworkError } from "../core/module-network-error.js";
import { DocumentModal } from "../documents/modal.js";
import { renderPanelStatus } from "../ui/panel-status.js";
import { messageHtml } from "../i18n/index.js";

const runtime = new LazyRuntime({
  isTransferFailure: isModuleNetworkError,
  prime: (entry) => prepareDocumentModule(entry ? "/creative-assets.bundle.js?retry=1" : "/creative-assets.bundle.js"),
  evaluate: (entry) => (entry ? import("/creative-assets.bundle.js?retry=1") : import("/creative-assets.bundle.js")),
});
/** Intent loads the optional reader/import UI; leaving its workspace invalidates a late module response. */
export class LazyCreativeAssetsPanel {
  private panel: CreativeAssetsPanel | null = null;
  private epoch = 0;
  private preparing: number | null = null;
  private readonly frame: DocumentModal;
  constructor(
    private readonly t: Translate,
    private readonly id: string,
    private readonly identity: string,
  ) {
    this.frame = new DocumentModal(t, id);
    this.frame.element.classList.add("creative-asset-dialog");
  }
  private begin() {
    this.panel?.close();
    const epoch = ++this.epoch;
    this.preparing = epoch;
    void this.frame
      .form(
        this.t("creative.file"),
        `<p role="status">${messageHtml("creative.assetOpening", undefined, this.t)}</p>`,
        this.t("documents.close"),
        async () => null,
      )
      .then(() => {
        if (this.preparing === epoch && this.epoch === epoch) this.close();
      });
    return epoch;
  }
  private ready(epoch: number) {
    if (epoch !== this.epoch) return false;
    this.preparing = null;
    this.frame.close();
    return true;
  }
  async open(
    action: "import" | "read" | "copy",
    project: string,
    asset: CreativeAsset | undefined,
    changed: () => Promise<void>,
    kind?: CreativeAssetKind,
  ) {
    const epoch = this.begin();
    try {
      const loaded = await runtime.load();
      if (!this.ready(epoch)) return;
      this.panel ??= new loaded.CreativeAssetsPanel(this.t, this.id, this.identity, this.frame);
      if (action === "import") await this.panel.import(project, changed, asset, kind);
      else if (asset && action === "read") await this.panel.read(asset, changed);
      else if (asset) await this.panel.copy(asset);
    } catch (error) {
      if (this.ready(epoch)) throw error;
    }
  }
  async follow(project: string, id: string, changed: () => Promise<void>, version?: string) {
    const epoch = this.begin();
    try {
      const loaded = await runtime.load();
      if (!this.ready(epoch)) return;
      this.panel ??= new loaded.CreativeAssetsPanel(this.t, this.id, this.identity, this.frame);
      await this.panel.read({ project, id, title: this.t("creative.assetOpening"), state: "saved" }, changed, version);
    } catch (error) {
      if (this.ready(epoch)) throw error;
    }
  }
  async readInline(
    asset: Pick<CreativeAsset, "project" | "id" | "title">,
    host: HTMLElement,
    title: HTMLElement,
    toolbar: HTMLElement,
    changed: () => Promise<void>,
    version?: string,
  ) {
    this.close();
    const epoch = this.epoch;
    renderPanelStatus(host, "creative.assetOpening", this.t);
    toolbar.replaceChildren();
    try {
      const loaded = await runtime.load();
      if (epoch !== this.epoch) return;
      this.panel ??= new loaded.CreativeAssetsPanel(this.t, this.id, this.identity, this.frame);
      return await this.panel.readInline({ ...asset, state: "saved" }, changed, host, title, toolbar, version);
    } catch {
      if (epoch !== this.epoch || !host.isConnected) return;
      renderPanelStatus(host, "creative.assetOpenFailed", this.t, {
        action: {
          label: "common.retry",
          run: () => {
            if (epoch === this.epoch && host.isConnected)
              void this.readInline(asset, host, title, toolbar, changed, version);
          },
        },
      });
    }
  }
  close() {
    this.epoch++;
    this.preparing = null;
    this.panel?.close();
    this.frame.close();
  }
}
