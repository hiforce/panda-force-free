import type { CreativeAsset } from "../../../shared/creative/assets.js";
import type { Translate } from "../../../shared/i18n/messages.js";
import { setMessageHtml } from "../../i18n/index.js";
import type { AuthoringAssetDirectory } from "./asset-directory.js";
import type { AuthoringIntegrations } from "./integrations.js";
import { PersonalCreationLibrary, type PersonalCategory } from "./personal-library.js";
import type { DocumentTreeIndex } from "./tree-model.js";
import type { DocumentTreeTrash } from "./trash.js";

type PersonalWorkspacePorts = {
  files: Pick<AuthoringAssetDirectory, "element" | "importFile" | "close" | "open" | "setCardView" | "refresh">;
  assets: AuthoringIntegrations["inlineAsset"];
  trash: Pick<DocumentTreeTrash, "close" | "show">;
  render(): void;
  controls(): void;
  report(error: unknown): void;
};

/** Personal Works owns its list, asset reader and focus. The workspace supplies the current selection fence. */
export class AuthoringPersonalWorkspace {
  readonly library: PersonalCreationLibrary;
  constructor(
    private readonly root: HTMLElement,
    t: Translate,
    identity: string,
    private readonly ports: PersonalWorkspacePorts,
  ) {
    this.library = new PersonalCreationLibrary(root, t, identity);
    this.library.update();
    this.get("[data-personal-files]").append(ports.files.element);
    this.get("[data-personal-import]").onclick = () => void ports.files.importFile();
    this.get("[data-personal-toggle-view]").onclick = () => {
      this.library.toggleView();
      ports.render();
    };
  }
  private get<T extends HTMLElement = HTMLElement>(selector: string) {
    return this.root.querySelector<T>(selector)!;
  }
  private get assetDetail() {
    return this.get("[data-personal-asset] [data-asset-detail]");
  }
  showCategory(category: PersonalCategory, trashFiles = false) {
    const { files, trash } = this.ports;
    if (this.library.selectCategory(category, trashFiles)) {
      this.get<HTMLInputElement>("#documentSearch").value = "";
      trash.close();
      if (category === "document" || (category === "trash" && !trashFiles)) files.close();
      else files.open("personal", category === "trash" ? { state: "trashed" } : { state: "saved", kind: category });
      if (category === "trash" && !trashFiles)
        void trash.show(this.get("[data-personal-deleted-documents]")).catch(this.ports.report);
    }
    this.ports.render();
  }
  renderDocuments(index: DocumentTreeIndex, loading: boolean, disabled: boolean) {
    this.library.update();
    this.ports.files.setCardView(this.library.view === "cards");
    this.library.documents(index, this.get<HTMLInputElement>("#documentSearch")?.value || "", loading, disabled);
  }
  prepareDocument(id: string, title: string, fromList: boolean) {
    this.ports.assets.close();
    this.showCategory("document");
    this.library.read("document", id, title, fromList);
    setMessageHtml(this.assetDetail, "");
  }
  closeReader(restore: boolean) {
    this.ports.assets.close();
    setMessageHtml(this.assetDetail, "");
    this.ports.render();
    this.library.showList(restore);
  }
  async readAsset(
    asset: Pick<CreativeAsset, "id" | "title" | "project">,
    version: string | undefined,
    fromList: boolean,
    lifecycle: { current(): boolean; removed(): void },
  ) {
    this.library.read("asset", asset.id, asset.title, fromList);
    const title = this.get("[data-personal-reader-title]");
    this.library.address("", asset.id, version, fromList);
    this.ports.controls();
    title.focus({ preventScroll: true });
    const opened = await this.ports.assets.readInline(
      asset,
      this.assetDetail,
      title,
      this.get("[data-personal-asset-commands]"),
      async () => {
        if (!lifecycle.current()) return;
        lifecycle.removed();
        this.library.address();
        await this.ports.files.refresh();
      },
      version,
    );
    if (opened && lifecycle.current() && this.library.category !== opened.kind) {
      this.showCategory(opened.kind);
      this.library.address("", asset.id, version);
    }
  }
}
