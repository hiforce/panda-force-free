import type { Translate } from "../../../shared/i18n/messages.js";
import { localizeText } from "../../i18n/index.js";
import type { AuthoringHeader } from "./header.js";

interface AuthoringControlState {
  fileMode: boolean;
  sourceView: boolean;
  embedded: boolean;
  workspaceReady: boolean;
  opening: boolean;
  personal: boolean;
  mobile: boolean;
  recordOpen: boolean;
  editing: boolean;
  saving: boolean;
  selected: boolean;
  canTrash(): boolean;
  titles: string[];
  busy: boolean;
  loading: boolean;
  pending: boolean;
}

/** Reflect the workspace state in the toolbar and directory without owning writes or selection. */
export class AuthoringControls {
  private treeKey = "";
  private treeRoot: Element | null = null;

  constructor(
    private readonly root: HTMLElement,
    private readonly t: Translate,
    private readonly header: AuthoringHeader,
    private readonly focusDocument: (active: boolean) => void,
  ) {}

  update(state: AuthoringControlState) {
    const { root } = this;
    const { fileMode, recordOpen, embedded, sourceView, editing, titles, mobile, personal } = state;
    root.classList.toggle("file-document-mode", fileMode);
    root.classList.toggle("document-open", recordOpen);
    root.classList.toggle("is-editing", editing);
    document.body.classList.toggle("document-focus-editing", root.isConnected && !sourceView && editing);
    document.body.classList.toggle(
      "project-creation-reading",
      embedded && root.isConnected && !sourceView && recordOpen,
    );
    this.focusDocument(root.isConnected && !sourceView && !embedded);
    this.updateToolbar(state);
    this.header.update(titles, mobile, personal ? "creative.myWork" : "documents.rootFolder");
    this.updateDirectory(state);
  }

  private updateToolbar({
    mobile,
    embedded,
    workspaceReady,
    opening,
    busy,
    loading,
    pending,
    selected,
    canTrash,
    fileMode,
    saving,
    recordOpen,
  }: AuthoringControlState) {
    const { root } = this;
    const get = (selector: string) => root.querySelector(selector);
    const more = get(".document-workspace-more"),
      target = get(
        mobile
          ? embedded
            ? ".authoring-directory-utilities"
            : ".authoring-directory-management"
          : ".documents-heading-actions",
      );
    if (more && target && more.parentElement !== target) target.append(more);
    for (const node of root.querySelectorAll<HTMLButtonElement>("[data-authoring-action]")) {
      const action = node.dataset.authoringAction || "",
        write = [
          "new",
          "new-ai",
          "ai-tasks",
          "new-template",
          "new-child",
          "directory-new",
          "directory-child",
          "move-document",
          "trash-document",
        ].includes(action);
      node.disabled =
        (write && (!workspaceReady || busy || loading || pending || opening)) ||
        (action === "refresh-tree" && loading) ||
        (["new-child", "directory-child", "move-document", "trash-document"].includes(action) && !selected) ||
        (["trash-document"].includes(action) && !canTrash());
      if (["new-template", "new-ai", "ai-tasks", "knowledge"].includes(action)) node.hidden = !fileMode;
      if (action === "knowledge") node.disabled = !workspaceReady || loading;
      if (action === "close-content" || action === "close-project-document") node.disabled = saving || opening;
      if (action === "close-project-document") node.hidden = !recordOpen;
      if (action === "new") node.classList.toggle("primary", !fileMode);
    }
  }

  private updateDirectory({ workspaceReady, opening, busy, loading, pending }: AuthoringControlState) {
    const { root } = this;
    const get = <T extends HTMLElement>(selector: string) => root.querySelector<T>(selector);
    const search = get<HTMLInputElement>("#documentSearch");
    if (search) search.disabled = !workspaceReady;
    const status = get("#documentTreeStatus");
    if (status) {
      status.hidden = !busy && !loading && !pending;
      localizeText(
        status.querySelector("span"),
        loading ? "documents.loading" : busy ? "documents.updatingTree" : "documents.uncertainTreeChange",
        undefined,
        this.t,
      );
      const retry = status.querySelector<HTMLButtonElement>("button")!;
      retry.hidden = busy || loading || !pending;
      retry.disabled = busy || loading;
    }
    get("#documentTree")?.setAttribute("aria-busy", String(busy || loading));
    const first = get("#documentTree")?.firstElementChild || null,
      key = JSON.stringify([workspaceReady, busy, loading, pending, opening]);
    if (first !== this.treeRoot || key !== this.treeKey) {
      this.treeRoot = first;
      this.treeKey = key;
      root
        .querySelectorAll<HTMLButtonElement>(".document-tree-title")
        .forEach((node) => (node.disabled = !workspaceReady || busy || opening));
      root
        .querySelectorAll<HTMLButtonElement>(".document-tree-more,.document-tree-handle")
        .forEach((node) => (node.disabled = busy || loading || pending || opening));
    }
  }
}
