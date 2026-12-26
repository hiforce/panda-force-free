import { mountAssetSurface } from "./asset-surface.js";
import { monitorAssetCleanup } from "./asset-cleanup.js";
import type { Translate } from "../../shared/i18n/messages.js";
import type { CreativeAsset, CreativeAssetKind } from "../../shared/creative/assets.js";
import { escapeHtml as e } from "../../shared/html.js";
import { DocumentModal } from "../documents/modal.js";
import { DocumentApiError } from "../documents/api.js";
import { errorText, setMessageHtml } from "../i18n/index.js";
import { creativeAssetsApi } from "./assets-api.js";
import { importCreativeAsset } from "./assets-import.js";
import { copyCreativeAsset } from "./assets-copy.js";
import { KnowledgePanel } from "../knowledge/lazy.js";
type AssetReadTarget = CreativeAsset | (Pick<CreativeAsset, "id" | "project" | "title"> & { state: "saved" });

/** Optional asset UI has one modal/request lifetime; editors and application-owned originals remain separate. */
export class CreativeAssetsPanel {
  private readonly modal: DocumentModal;
  private readonly knowledge: KnowledgePanel;
  private epoch = 0;
  private controller: AbortController | null = null;
  constructor(
    private readonly t: Translate,
    id: string,
    identity: string,
    frame?: DocumentModal,
  ) {
    this.modal = frame ?? new DocumentModal(t, id);
    this.knowledge = new KnowledgePanel(t, identity);
    this.modal.element.classList.add("creative-asset-dialog");
  }
  close() {
    this.epoch++;
    this.controller?.abort();
    this.knowledge.close();
    this.modal.close();
  }
  private begin() {
    this.close();
    this.controller = new AbortController();
    return { controller: this.controller, epoch: this.epoch, signal: this.controller.signal };
  }
  async import(project: string, changed: () => Promise<void>, previous?: CreativeAsset, kind?: CreativeAssetKind) {
    const scope = this.begin();
    try {
      const result = await importCreativeAsset(this.modal, this.t, project, scope.signal, previous, kind);
      if (result && scope.epoch === this.epoch) await changed();
    } finally {
      if (scope.epoch === this.epoch) this.controller?.abort();
    }
  }
  async copy(asset: CreativeAsset) {
    const scope = this.begin();
    try {
      await copyCreativeAsset(this.modal, this.t, asset, scope.signal);
    } catch (error) {
      if (scope.epoch === this.epoch && !scope.signal.aborted)
        await this.modal.form(
          this.t("creative.copy"),
          `<p role="alert">${e(errorText(error instanceof DocumentApiError ? error.payload : null, this.t, "documents.unavailable"))}</p>`,
          this.t("documents.close"),
          async () => null,
        );
    } finally {
      if (scope.epoch === this.epoch) this.controller?.abort();
    }
  }
  async read(asset: AssetReadTarget, changed: () => Promise<void>, expectedVersion?: string) {
    if (asset.state === "trashed") return this.restore(asset, changed);
    if (asset.state === "purging" || asset.state === "purged") return this.cleanup(asset, changed);
    const scope = this.begin(),
      t = this.t;
    const closed = this.modal.form(
      asset.title,
      `<div data-asset-detail><p role="status">${e(t("documents.loading"))}</p></div>`,
      t("documents.close"),
      async () => null,
    );
    void closed.then(() => {
      if (scope.epoch === this.epoch) this.controller?.abort();
    });
    await this.readSurface(
      asset,
      changed,
      this.modal.element.querySelector<HTMLElement>("[data-asset-detail]")!,
      this.modal.element.querySelector<HTMLElement>("header h2")!,
      scope,
      () => this.read(asset, changed, expectedVersion),
      expectedVersion,
    );
  }
  async readInline(
    asset: AssetReadTarget,
    changed: () => Promise<void>,
    body: HTMLElement,
    title: HTMLElement,
    toolbar: HTMLElement,
    expectedVersion?: string,
  ): Promise<CreativeAsset | undefined> {
    const scope = this.begin();
    return this.readSurface(
      asset,
      changed,
      body,
      title,
      scope,
      () => this.readInline(asset, changed, body, title, toolbar, expectedVersion),
      expectedVersion,
      toolbar,
    );
  }
  private async readSurface(
    asset: AssetReadTarget,
    changed: () => Promise<void>,
    body: HTMLElement,
    title: HTMLElement,
    scope: { epoch: number; signal: AbortSignal },
    retry: () => Promise<unknown>,
    expectedVersion?: string,
    toolbar?: HTMLElement,
  ) {
    const t = this.t;
    try {
      const [value, access] = await Promise.all([
        creativeAssetsApi.detail(asset.project, asset.id, scope.signal),
        creativeAssetsApi.capabilities(asset.project, scope.signal),
      ]);
      if (scope.epoch !== this.epoch || scope.signal.aborted) return;
      title.textContent = value.asset.title;
      if (toolbar) title.title = value.asset.title;
      title.setAttribute("data-i18n-ignore", "");
      if (expectedVersion && expectedVersion !== value.asset.version) {
        body.textContent = t("creative.assetVersionChanged");
        return value.asset;
      }
      const surface = mountAssetSurface({
        body,
        toolbar,
        t,
        value,
        contribute: access.contribute,
        signal: scope.signal,
      });
      this.bindRetry(body, retry);
      surface.querySelector<HTMLButtonElement>("[data-asset-copy]")!.addEventListener(
        "click",
        () => {
          void this.copy(value.asset);
        },
        { signal: scope.signal },
      );
      surface.querySelector<HTMLButtonElement>("[data-asset-replace]")?.addEventListener(
        "click",
        () => {
          void this.import(asset.project, changed, value.asset);
        },
        { signal: scope.signal },
      );
      surface.querySelector<HTMLButtonElement>("[data-asset-trash]")?.addEventListener(
        "click",
        () => {
          void this.trash(value.asset, changed);
        },
        { signal: scope.signal },
      );
      surface.querySelector<HTMLButtonElement>("[data-asset-knowledge]")?.addEventListener(
        "click",
        () => {
          const kind = value.asset.kind;
          if (kind !== "web" && kind !== "slides") return;
          void this.knowledge.open({
            project: asset.project,
            sources: [{ id: value.asset.id, title: value.asset.title, kind }],
            selected: [value.asset.id],
          });
        },
        { signal: scope.signal },
      );
      return value.asset;
    } catch (error) {
      if (scope.epoch !== this.epoch || scope.signal.aborted) return;
      const message = errorText(error instanceof DocumentApiError ? error.payload : null, t, "documents.unavailable");
      const version = expectedVersion ?? ("version" in asset ? asset.version : undefined),
        download = version && (!(error instanceof DocumentApiError) || ![403, 404, 409].includes(error.status));
      setMessageHtml(
        body,
        `<p role="status">${e(message)}</p><button type="button" class="wb-button" data-asset-view-retry>${e(t("common.retry"))}</button>${download ? `<a class="wb-button" href="${e(creativeAssetsApi.content(asset.project, asset.id, version!))}" download>${e(t("creative.assetDownload"))}</a>` : ""}`,
      );
      this.bindRetry(body, retry);
    }
  }
  private bindRetry(body: HTMLElement, read: () => Promise<unknown>) {
    const retry = body.querySelector<HTMLButtonElement>("[data-asset-view-retry]");
    if (retry)
      retry.onclick = () => {
        retry.disabled = true;
        void read();
      };
  }
  private async trash(asset: CreativeAsset, changed: () => Promise<void>) {
    const scope = this.begin(),
      operationId = crypto.randomUUID();
    const result = await this.modal.form(
      this.t("creative.assetTrash"),
      `<p>${e(this.t("creative.assetTrashHint"))}</p><p data-i18n-ignore>${e(asset.title)}</p>`,
      this.t("creative.assetTrash"),
      () => creativeAssetsApi.trash(asset, operationId),
      { tone: "danger" },
    );
    if (result && scope.epoch === this.epoch) await changed();
  }
  private async restore(asset: CreativeAsset, changed: () => Promise<void>) {
    const scope = this.begin(),
      operationId = crypto.randomUUID();
    let ready = false,
      contribute = false;
    const result = this.modal.form(
      this.t("creative.assetRestore"),
      `<p>${e(this.t("creative.assetTrashScope"))}</p><p data-i18n-ignore>${e(asset.title)}</p><p data-asset-trash-access role="status">${e(this.t("documents.loading"))}</p><button type="button" class="wb-button danger" data-asset-permanent hidden>${e(this.t("creative.assetPermanentDelete"))}</button>`,
      this.t("creative.assetRestore"),
      () => (contribute ? creativeAssetsApi.restore(asset, operationId) : Promise.resolve(null)),
      { canSubmit: () => ready },
    );
    void result.then(async (value) => {
      if (scope.epoch === this.epoch) {
        this.controller?.abort();
        if (value) await changed();
      }
    });
    try {
      const access = await creativeAssetsApi.capabilities(asset.project, scope.signal);
      if (scope.epoch !== this.epoch || scope.signal.aborted) return;
      ready = true;
      contribute = access.contribute;
      const notice = this.modal.element.querySelector<HTMLElement>("[data-asset-trash-access]");
      if (notice) notice.textContent = "";
      const submit = this.modal.element.querySelector<HTMLButtonElement>('[type="submit"]')!;
      submit.disabled = false;
      if (!contribute) submit.textContent = this.t("documents.close");
      const remove = this.modal.element.querySelector<HTMLButtonElement>("[data-asset-permanent]")!;
      remove.hidden = !contribute;
      remove.onclick = () => {
        void this.permanentDelete(asset, changed);
      };
    } catch (error) {
      if (scope.epoch !== this.epoch || scope.signal.aborted) return;
      const notice = this.modal.element.querySelector<HTMLElement>("[data-asset-trash-access]");
      if (notice)
        notice.textContent = errorText(
          error instanceof DocumentApiError ? error.payload : null,
          this.t,
          "documents.unavailable",
        );
    }
  }
  private async permanentDelete(asset: CreativeAsset, changed: () => Promise<void>) {
    const scope = this.begin(),
      operationId = crypto.randomUUID();
    const result = await this.modal.form(
      this.t("creative.assetPermanentDelete"),
      `<p>${e(this.t("creative.assetPermanentHint"))}</p><p data-i18n-ignore>${e(asset.title)}</p>`,
      this.t("creative.assetPermanentDelete"),
      () => creativeAssetsApi.permanentDelete(asset, operationId, scope.signal),
      { tone: "danger" },
    );
    if (!result || scope.epoch !== this.epoch) return;
    await changed();
    if (scope.epoch === this.epoch) await this.cleanup(result.asset, changed);
  }
  private cleanup(asset: CreativeAsset, changed: () => Promise<void>) {
    return monitorAssetCleanup(this.modal, this.t, asset, changed, this.begin().controller);
  }
}
