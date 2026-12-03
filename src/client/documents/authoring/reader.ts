import type { CreativeAsset } from "../../../shared/creative/assets.js";
import { escapeHtml } from "../../../shared/html.js";
import type { Translate } from "../../../shared/i18n/messages.js";
import { messageHtml, setMessageHtml } from "../../i18n/index.js";
import { empty } from "../views.js";
import type { AuthoringDirectory } from "./directory.js";
import type { AuthoringEditorHost } from "./editor-host.js";
import type { AuthoringPersonalWorkspace } from "./personal-workspace.js";
import type { DocumentTreeIndex } from "./tree-model.js";

interface ReaderContext {
  projectId: string;
  index: DocumentTreeIndex;
  embedded: boolean;
  personal: AuthoringPersonalWorkspace | null;
  ready: boolean;
  current(): boolean;
}

interface ReaderOptions {
  root: HTMLElement;
  t: Translate;
  editors: AuthoringEditorHost;
  directory: AuthoringDirectory;
  context(): ReaderContext;
  beforeDocument(): void;
  controls(): void;
  commitDocument(id: string, fromList: boolean): void;
  closeDocument(): void;
  renderTree(): void;
  report(error: unknown): void;
}

/** Owns the current reader request and the controls blocked while a document loads. */
export class AuthoringReader {
  private selection = 0;
  private pendingDocument = false;

  constructor(private readonly options: ReaderOptions) {}

  get opening() {
    return this.pendingDocument;
  }

  invalidate() {
    this.selection++;
    this.pendingDocument = false;
  }

  private begin(context: ReaderContext, document: boolean) {
    const selection = ++this.selection;
    this.pendingDocument = document;
    return () => selection === this.selection && context.current();
  }

  async select(id: string, edit = false, fromList = false) {
    const { root, directory, editors, context, beforeDocument, controls } = this.options;
    const request = context();
    const node = request.index.byId.get(id);
    if (!request.ready || !node) return;
    const scroll = root.closest(".workbench-view");
    if (request.embedded && directory.mobile.matches && !editors.current.record) directory.rememberScroll(scroll);
    const current = this.begin(request, true);
    request.personal?.prepareDocument(id, node.document.title, fromList);
    beforeDocument();
    try {
      await editors.current.select(id, node.document.spaceId);
      if (!current() || editors.current.id !== id) return;
      this.presentDocument(id, edit, fromList, !!request.personal);
    } catch (error) {
      if (!current()) return;
      if (!request.personal) throw error;
      this.presentFailure(id, error);
    } finally {
      if (current()) {
        this.pendingDocument = false;
        controls();
        if (request.embedded && directory.mobile.matches && !edit && editors.current.id === id) {
          scroll?.scrollTo(0, 0);
          root.querySelector<HTMLButtonElement>("[data-project-reader-back]")?.focus({ preventScroll: true });
        }
      }
    }
  }

  private presentDocument(id: string, edit: boolean, fromList: boolean, personal: boolean) {
    const { root, directory, editors, commitDocument, renderTree } = this.options;
    commitDocument(id, fromList);
    directory.set(false);
    if (edit) {
      editors.current.beginEditing();
      const title = root.querySelector<HTMLInputElement | HTMLTextAreaElement>("#documentTitle");
      title?.focus({ preventScroll: true });
      title?.select();
    }
    renderTree();
    if (personal && !edit)
      root.querySelector<HTMLElement>("[data-personal-reader-title]")?.focus({ preventScroll: true });
  }

  private presentFailure(id: string, error: unknown) {
    const { root, t, report } = this.options;
    setMessageHtml(
      root.querySelector("#documentEditor"),
      empty(t, "documents.unavailable") +
        `<button type="button" class="wb-button" data-personal-document="${escapeHtml(id)}">${messageHtml("common.retry", {}, t)}</button>`,
    );
    report(error);
  }

  resetDocument() {
    const { root, editors } = this.options;
    this.invalidate();
    editors.current.mount(root.querySelector<HTMLElement>("#documentEditor")!);
  }

  closePersonal(restore = true) {
    const { editors, context } = this.options;
    const { personal } = context();
    if (!personal || editors.current.saving) return;
    this.resetDocument();
    personal.closeReader(restore);
  }

  async openAsset(asset: Pick<CreativeAsset, "id" | "title" | "project">, version?: string, fromList = false) {
    const { root, directory, editors, context } = this.options;
    const request = context();
    if (!request.personal || !request.ready || editors.current.saving || asset.project !== request.projectId) return;
    const current = this.begin(request, false);
    editors.current.mount(root.querySelector<HTMLElement>("#documentEditor")!);
    directory.set(false);
    await request.personal.readAsset(asset, version, fromList, { current, removed: () => this.closePersonal() });
  }

  closeProject() {
    const { root, directory, editors, closeDocument } = this.options;
    if (this.opening || editors.current.saving) return;
    const previous = editors.current.id;
    this.resetDocument();
    closeDocument();
    const row = root.querySelector<HTMLButtonElement>(`.document-tree-title[data-id="${CSS.escape(previous)}"]`);
    directory.restoreScroll();
    (row || root.querySelector<HTMLInputElement>("#documentSearch"))?.focus({ preventScroll: true });
  }
}
