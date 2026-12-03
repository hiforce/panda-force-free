import type { DocumentTreeMutation, DocumentTreeTarget } from "../../../shared/documents/navigation.js";
import { DocumentApiError } from "../api.js";
import type { AuthoringAssetDirectory } from "./asset-directory.js";
import type { AuthoringDirectory } from "./directory.js";
import type { AuthoringEditorHost } from "./editor-host.js";
import type { AuthoringReader } from "./reader.js";
import type { DocumentTemplatePicker } from "./template-picker.js";
import type { DocumentTreeTrash } from "./trash.js";
import type { DocumentTreeActions } from "./tree-actions.js";
import type { DocumentTreeMenu, TreeMenuAction } from "./tree-menu.js";
import type { DocumentTreeIndex } from "./tree-model.js";
import type { DocumentTreeSession } from "./tree-session.js";
import type { DocumentTreeView } from "./tree-view.js";
import type { AuthoringWorkspaceRoute } from "./workspace-route.js";

interface AuthoringTreeCommandPorts {
  root: HTMLElement;
  route: Pick<AuthoringWorkspaceRoute, "capture" | "embedded" | "project" | "sources">;
  session: Pick<DocumentTreeSession, "busy" | "pending" | "refresh" | "retry" | "mutate">;
  reader: Pick<AuthoringReader, "select" | "closePersonal" | "resetDocument">;
  editors: Pick<AuthoringEditorHost, "current">;
  directory: Pick<AuthoringDirectory, "set" | "cancelDrag" | "mobile">;
  menu: Pick<DocumentTreeMenu, "close">;
  view: Pick<DocumentTreeView, "reveal">;
  files: Pick<AuthoringAssetDirectory, "refresh">;
  actions: Pick<DocumentTreeActions, "create" | "move" | "run">;
  templatePicker: Pick<DocumentTemplatePicker, "open" | "close">;
  trash: Pick<DocumentTreeTrash, "show">;
  fileMode(): boolean;
  personal(): boolean;
  address(documentId: string): void;
  reindex(): DocumentTreeIndex;
  render(): void;
  welcome(): void;
  clearNotice(): void;
  restoredToRoot(): void;
  report(error: unknown): void;
}

/** Tree commands own mounted workspace effects, while the session owns durable writes and exact retry. */
export class AuthoringTreeCommands {
  constructor(private readonly ports: AuthoringTreeCommandPorts) {}

  async execute(operation: () => Promise<unknown>) {
    const { route, clearNotice, report, session } = this.ports;
    const current = route.capture();
    clearNotice();
    try {
      await operation();
    } catch (error) {
      if (!current() || route.sources) return;
      report(error);
      if (error instanceof DocumentApiError && error.status === 409)
        await session.refresh().catch((failure) => {
          if (current() && !route.sources) report(failure);
        });
    }
  }

  async completed(result: DocumentTreeMutation, kind: string) {
    const { route, reindex, reader, editors, personal, restoredToRoot, address, view, render, report } = this.ports;
    if (route.sources || result.tree.projectId !== route.project) return;
    const current = route.capture();
    const index = reindex();
    if (kind === "create" || kind === "create-template" || kind === "restore") {
      try {
        await reader.select(result.operation.documentId, kind !== "restore");
      } catch (error) {
        if (current() && !route.sources) report(error);
        return;
      }
      if (current() && result.operation.restoredToRoot && editors.current.id === result.operation.documentId)
        restoredToRoot();
      return;
    }
    if (kind === "trash" && result.operation.affectedDocumentIds.includes(editors.current.id)) {
      if (personal()) reader.closePersonal();
      else reader.resetDocument();
      address("");
    }
    if (kind === "rename") {
      const record = index.byId.get(result.operation.documentId)?.document;
      if (record && editors.current.id === record.id) editors.current.acceptRename(record);
    }
    if (kind === "move") view.reveal(index, result.operation.documentId);
    render();
  }

  async refresh() {
    const { route, menu, directory, files, session, root, welcome } = this.ports;
    const current = route.capture();
    menu.close();
    directory.cancelDrag();
    void files.refresh();
    await session.refresh();
    if (current() && route.embedded && root.querySelector(".project-document-welcome")) welcome();
  }

  async retry() {
    const { session, route } = this.ports;
    const current = route.capture();
    const command = session.pending;
    if (!command) return;
    try {
      const result = await session.retry();
      if (result && current()) await this.completed(result, command.intent.kind);
    } catch (error) {
      // The recovery row already explains an uncertain command and disappears when its receipt arrives.
      if (current() && session.pending?.id !== command.id) throw error;
    }
  }

  async create(parentId: string | null) {
    const { root, directory, actions } = this.ports;
    const add = root.querySelector<HTMLDetailsElement>(".authoring-directory-add");
    if (add) add.open = false;
    directory.set(false);
    await actions.create(parentId);
  }

  async createFromTemplate(parentId: string | null) {
    const { fileMode, session, route, directory, templatePicker } = this.ports;
    if (!fileMode() || session.busy || session.pending) return;
    const current = route.capture();
    directory.set(false);
    const result = await templatePicker.open(parentId, async (intent) => {
      if (!current()) return null;
      try {
        return await session.mutate(intent);
      } catch (error) {
        if (current() && session.pending) templatePicker.close();
        throw error;
      }
    });
    if (result && current()) await this.completed(result, "create-template");
  }

  choose(kind: TreeMenuAction, id: string) {
    return kind === "new-child-template" ? this.createFromTemplate(id) : this.ports.actions.run(kind, id);
  }

  move(id: string, target: DocumentTreeTarget) {
    return this.ports.actions.move(id, target);
  }

  async showTrash() {
    const { reader, address, render, trash, route, directory, root } = this.ports;
    const current = route.capture();
    reader.resetDocument();
    address("");
    render();
    await trash.show(root.querySelector<HTMLElement>("#documentEditor")!);
    if (current() && route.embedded && directory.mobile.matches)
      root.querySelector(".document-trash")?.scrollIntoView({ block: "start" });
  }
}
