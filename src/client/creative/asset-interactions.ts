import type { CreativeAsset } from "../../shared/creative/assets.js";
import type { MessageId, Translate } from "../../shared/i18n/messages.js";
import { projectCreationPath } from "../../shared/project-creation-route.js";
import { createLatestRequestGate } from "../core/request-generation.js";
import { LazyCreativeAssetsPanel } from "./assets-lazy.js";
import type { CreativeFilter } from "./cards.js";
import { projectAssetKind } from "./project-gallery.js";

interface CreativeAssetInteractionPorts {
  context(): { host: HTMLElement | null; project: string; filter: CreativeFilter };
  findAsset(id: string): CreativeAsset | undefined;
  navigate(path: string): void;
  refresh(): Promise<void>;
  render(): void;
  notice(message: MessageId | null, failed?: boolean): void;
}

/** Keeps asset readers, deferred effects and directory focus with the selection that opened them. */
export class CreativeAssetInteractions {
  private readonly modal: LazyCreativeAssetsPanel;
  private readonly inline: LazyCreativeAssetsPanel;
  private readonly mount = createLatestRequestGate();
  private readonly modalRequests = createLatestRequestGate();
  private readonly modalNotices = createLatestRequestGate();
  private readonly inlineRequests = createLatestRequestGate();
  private modalKey = "";
  private inlineKey = "";
  private selected = "";
  private scroll = 0;

  constructor(
    private readonly t: Translate,
    identity: string,
    context: string,
    private readonly ports: CreativeAssetInteractionPorts,
  ) {
    this.modal = new LazyCreativeAssetsPanel(t, context + "CreativeAssetsDialog", identity);
    this.inline = new LazyCreativeAssetsPanel(t, "projectAssetReaderActions", identity);
  }

  get selectedId() {
    return this.selected;
  }

  reset() {
    this.mount.next();
    this.invalidateModal();
    this.inlineRequests.next();
    this.inline.close();
    this.inlineKey = this.selected = "";
    this.scroll = 0;
  }

  clearModalNotice() {
    this.modalNotices.next();
    this.ports.notice(null);
  }

  private invalidateModal() {
    this.modalRequests.next();
    this.modalKey = "";
    this.modal.close();
    this.clearModalNotice();
  }

  private path(id?: string) {
    const { project, filter } = this.ports.context();
    const url = new URL(projectCreationPath(project, filter), location.origin);
    if (id) url.searchParams.set("asset", id);
    return url.pathname + url.search;
  }

  returnToCatalog() {
    this.ports.navigate(this.path());
  }

  bindEscape(host: HTMLElement) {
    host.querySelector("[data-project-asset-reader]")?.addEventListener("keydown", (event) => {
      if (event instanceof KeyboardEvent && event.key === "Escape" && !event.defaultPrevented) {
        event.preventDefault();
        this.returnToCatalog();
      }
    });
  }

  follow() {
    const { host, project, filter } = this.ports.context();
    if (!host) return;
    const params = new URL(location.href).searchParams;
    const id = params.get("asset");
    const version = params.get("assetVersion") || undefined;
    const gallery = host.querySelector<HTMLElement>("[data-project-gallery]");
    if (!gallery) {
      this.followModal(project, id, version);
      return;
    }
    const reader = gallery.querySelector<HTMLElement>("[data-project-asset-reader]")!;
    if (!id || filter === "trash") {
      this.closeInline(gallery, reader);
      return;
    }
    this.openInline(project, id, version, gallery, reader);
  }

  private followModal(project: string, id: string | null, version?: string) {
    if (!id) {
      if (this.modalKey) this.invalidateModal();
      return;
    }
    const key = JSON.stringify([project, id, version]);
    if (this.modalKey === key) return;
    this.modalKey = key;
    this.clearModalNotice();
    const request = this.modalRequests.next();
    const notice = this.modalNotices.current;
    const current = () => this.modalRequests.isCurrent(request);
    void this.modal
      .follow(
        project,
        id,
        async () => {
          if (current()) await this.ports.refresh();
        },
        version,
      )
      .catch(() => {
        if (current() && this.modalNotices.isCurrent(notice)) this.ports.notice("documents.unavailable", true);
      });
  }

  private closeInline(gallery: HTMLElement, reader: HTMLElement) {
    const previous = this.selected;
    if (!previous) return;
    this.inlineRequests.next();
    this.selected = this.inlineKey = "";
    this.inline.close();
    gallery.removeAttribute("data-open");
    reader.hidden = true;
    reader.querySelector("[data-project-asset-content]")!.replaceChildren();
    reader.querySelector("[data-project-asset-commands]")!.replaceChildren();
    this.ports.render();
    const scroller = gallery.closest<HTMLElement>(".workbench-view");
    if (scroller) scroller.scrollTop = this.scroll;
    const source = gallery.querySelector<HTMLElement>('[data-creative-asset="' + CSS.escape(previous) + '"]');
    (source || gallery.querySelector<HTMLElement>("[data-creative-search]"))?.focus({ preventScroll: true });
  }

  private openInline(
    project: string,
    id: string,
    version: string | undefined,
    gallery: HTMLElement,
    reader: HTMLElement,
  ) {
    const key = JSON.stringify([project, id, version]);
    if (this.inlineKey === key) return;
    const request = this.inlineRequests.next();
    const generation = this.mount.current;
    const current = () => this.inlineRequests.isCurrent(request);
    const scroller = gallery.closest<HTMLElement>(".workbench-view");
    if (!this.selected) this.scroll = scroller?.scrollTop ?? 0;
    this.selected = id;
    this.inlineKey = key;
    const existing = this.ports.findAsset(id);
    const title = reader.querySelector<HTMLElement>("[data-project-asset-title]")!;
    title.textContent = existing?.title || this.t("creative.assetOpening");
    title.title = title.textContent;
    reader.dataset.assetKind = existing?.kind || "";
    gallery.dataset.open = "";
    reader.hidden = false;
    this.ports.render();
    if (scroller) scroller.scrollTop = 0;
    reader.querySelector<HTMLElement>("[data-project-asset-close]")?.focus({ preventScroll: true });
    const surface = reader.querySelector<HTMLElement>("[data-project-asset-content]")!;
    const commands = reader.querySelector<HTMLElement>("[data-project-asset-commands]")!;
    void this.inline
      .readInline(
        { project, id, title: title.textContent },
        surface,
        title,
        commands,
        async () => {
          if (!current()) return;
          this.returnToCatalog();
          if (this.mount.isCurrent(generation)) await this.ports.refresh();
        },
        version,
      )
      .then((asset) => {
        if (asset && current()) reader.dataset.assetKind = asset.kind;
      });
  }

  async open(action: "import" | "read" | "copy", id?: string) {
    const { project, filter } = this.ports.context();
    const asset = id ? this.ports.findAsset(id) : undefined;
    if (action === "read" && asset?.state === "saved" && project !== "personal") {
      this.ports.navigate(this.path(asset.id));
      return;
    }
    const request = this.modalRequests.next();
    const notice = this.modalNotices.current;
    const current = () => this.modalRequests.isCurrent(request);
    const currentNotice = () => current() && this.modalNotices.isCurrent(notice);
    this.ports.notice("documents.loading");
    try {
      await this.modal.open(
        action,
        project,
        asset,
        async () => {
          if (current()) await this.ports.refresh();
        },
        action === "import" && project !== "personal" ? projectAssetKind(filter) : undefined,
      );
    } catch {
      if (currentNotice()) this.ports.notice("documents.unavailable", true);
      return;
    }
    if (currentNotice()) this.ports.notice(null);
  }
}
