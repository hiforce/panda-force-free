import type { Translate } from "../../../shared/i18n/messages.js";
import { setMessageHtml } from "../../i18n/index.js";
import { DocumentApiError, documentJson } from "../api.js";
import type { DocumentDialogs } from "../dialogs.js";
import { empty } from "../views.js";
import type { AuthoringAssetDirectory } from "./asset-directory.js";
import type { AuthoringDirectory } from "./directory.js";
import type { AuthoringEditorHost, AuthoringStorageCapabilities } from "./editor-host.js";
import type { AuthoringFeaturePanels } from "./feature-panels.js";
import type { AuthoringHeader } from "./header.js";
import type { AuthoringIntegrations } from "./integrations.js";
import { AuthoringPersonalWorkspace } from "./personal-workspace.js";
import type { AuthoringReader } from "./reader.js";
import type { DocumentTemplatePicker } from "./template-picker.js";
import type { DocumentTreeTrash } from "./trash.js";
import type { AuthoringTreeCommands } from "./tree-commands.js";
import type { DocumentTreeMenu } from "./tree-menu.js";
import type { DocumentTreeIndex } from "./tree-model.js";
import type { DocumentTreeSession } from "./tree-session.js";
import type { DocumentTreeView } from "./tree-view.js";
import { authoringButton as button, authoringFrame } from "./views.js";
import type { AuthoringWorkspaceRoute } from "./workspace-route.js";

interface WorkspaceLifecyclePorts {
  root: HTMLElement;
  t: Translate;
  identityKey: string;
  route: AuthoringWorkspaceRoute;
  sources: { show(host: HTMLElement, project: string): void; hide(): void };
  projects: () => readonly { id: string; name: string }[];
  integrations: Pick<AuthoringIntegrations, "inlineAsset" | "projectFrame" | "updateProjectHeading">;
  layout: {
    directory: Pick<AuthoringDirectory, "reset" | "set" | "connectSearch" | "connectReorder">;
    header: Pick<AuthoringHeader, "mount">;
    view: Pick<DocumentTreeView, "open" | "query" | "selected" | "search" | "expand" | "cancelSearch">;
    files: Pick<
      AuthoringAssetDirectory,
      "element" | "open" | "close" | "importFile" | "search" | "setCardView" | "refresh"
    >;
    menu: Pick<DocumentTreeMenu, "close">;
  };
  surfaces: {
    editors: Pick<AuthoringEditorHost, "current" | "open">;
    reader: Pick<AuthoringReader, "invalidate" | "opening" | "select" | "openAsset" | "closePersonal" | "closeProject">;
    dialogs: Pick<DocumentDialogs, "close">;
    templatePicker: Pick<DocumentTemplatePicker, "close">;
    trash: Pick<DocumentTreeTrash, "close" | "show">;
    featurePanels: Pick<AuthoringFeaturePanels, "closeCreation" | "closeKnowledge" | "showKnowledgeRecord">;
  };
  tree: {
    session: Pick<DocumentTreeSession, "open" | "close" | "refresh" | "loading" | "busy" | "pending">;
    commands: Pick<AuthoringTreeCommands, "execute" | "move">;
    index(): DocumentTreeIndex;
  };
  renderTree(): void;
  controls(): void;
  welcome(): void;
  onDocumentFocusChanged?: (active: boolean) => void;
  report(error: unknown): void;
}

/** Owns the project surface from mount through capability resolution to teardown. */
export class AuthoringWorkspaceLifecycle {
  private focused = false;
  private usingFiles = false;
  private loaded = false;
  private personalWorkspace: AuthoringPersonalWorkspace | null = null;

  constructor(private readonly ports: WorkspaceLifecyclePorts) {}

  get fileMode() {
    return this.usingFiles;
  }
  get ready() {
    return this.loaded;
  }
  get personal() {
    return this.personalWorkspace;
  }

  focusDocument(active: boolean) {
    if (this.focused === active) return;
    this.focused = active;
    this.ports.onDocumentFocusChanged?.(active);
  }

  private find<T extends HTMLElement = HTMLElement>(selector: string) {
    return this.ports.root.querySelector<T>(selector);
  }

  private clear() {
    const { root, route, layout, surfaces, integrations, tree } = this.ports;
    surfaces.reader.invalidate();
    route.invalidate();
    this.loaded = false;
    layout.directory.reset();
    layout.menu.close();
    layout.view.cancelSearch();
    layout.directory.set(false);
    surfaces.trash.close();
    surfaces.templatePicker.close();
    surfaces.featurePanels.closeCreation();
    layout.files.close();
    integrations.inlineAsset.close();
    this.personalWorkspace = null;
    surfaces.featurePanels.closeKnowledge();
    tree.session.close();
    surfaces.editors.current.detach();
    surfaces.dialogs.close();
    document.body.classList.remove("document-focus-editing", "project-creation-reading");
    root.classList.remove("document-open", "is-editing", "personal-content-open");
  }

  enterSources() {
    const { root, t, route, sources } = this.ports;
    route.enterSources(
      () => this.clear(),
      () => {
        this.focusDocument(false);
        root.classList.remove("project-document-authoring");
      },
      () => {
        setMessageHtml(
          root,
          `<div class="document-sources-back">${button(t, "documents.backToDocuments", "back")}</div><div id="authoringConnectedSources"></div>`,
        );
        sources.show(this.find("#authoringConnectedSources")!, route.project);
      },
    );
  }

  reload() {
    const { route, layout } = this.ports;
    return this.load(route.project, route.requestedDocument, layout.view.query);
  }

  leaveSources() {
    const { route } = this.ports;
    return route.leaveSources(() => this.load(route.project, route.requestedDocument));
  }

  private prepareSurface(project: string, query: string) {
    const { root, route, t, integrations, identityKey, layout, tree, surfaces, renderTree, controls, report } =
      this.ports;
    const { directory, files, header, menu, view } = layout;
    const { session, commands, index } = tree;
    const { trash, reader } = surfaces;
    root.classList.add("project-document-authoring");
    this.focusDocument(root.isConnected && !route.embedded);
    root.classList.toggle("project-creation-documents", route.embedded);
    setMessageHtml(root, authoringFrame(t, project, route.embedded ? integrations.projectFrame(project) : undefined));
    root.classList.toggle("personal-creation-library", project === "personal");
    if (project === "personal")
      this.personalWorkspace = new AuthoringPersonalWorkspace(root, t, identityKey, {
        files,
        assets: integrations.inlineAsset,
        trash,
        render: renderTree,
        controls,
        report,
      });
    header.mount();
    setMessageHtml(this.find("#documentEditor"), empty(t, "documents.loading"));
    view.open(project);
    view.query = query;
    session.open(project);
    directory.connectSearch(query, (value) => {
      view.search(value, renderTree);
      files.search(value);
      menu.close();
    });
    if (!this.personal)
      directory.connectReorder(
        index,
        () => !session.busy && !session.loading && !session.pending && !reader.opening,
        (id) => {
          view.expand(id);
          renderTree();
        },
        (id, target) => void commands.execute(() => commands.move(id, target)),
      );
  }

  private async load(project: string, documentId = "", query = "") {
    const { route, sources, tree } = this.ports;
    this.clear();
    sources.hide();
    const { current, signal } = route.begin(project, documentId);
    this.usingFiles = false;
    this.prepareSurface(project, query);
    try {
      const [capabilities] = await Promise.all([
        documentJson<AuthoringStorageCapabilities>(
          "/api/project-documents/capabilities?" + new URLSearchParams({ project }),
          "GET",
          undefined,
          signal,
        ),
        tree.session.refresh(),
      ]);
      if (current()) await this.openWorkspace(project, documentId, capabilities);
    } catch (error) {
      if (current()) this.showLoadFailure(error);
    }
  }

  private async openWorkspace(project: string, documentId: string, capabilities: AuthoringStorageCapabilities) {
    const { root, route, layout, surfaces, tree, controls, welcome } = this.ports;
    this.usingFiles = capabilities.storage === "files";
    if (!this.fileMode && route.requestsSources()) return this.enterSources();
    surfaces.editors.open(
      this.find("#documentEditor")!,
      project,
      capabilities,
      this.personal
        ? {
            commands: this.find("[data-personal-doc-commands]")!,
            title: this.find("[data-personal-reader-title]")!,
          }
        : undefined,
    );
    this.loaded = true;
    if (this.fileMode) {
      root.querySelector('[data-authoring-action="sources"]')?.remove();
      if (!this.personal) {
        layout.files.open(project);
        this.find("#documentTree")!.append(layout.files.element);
      }
    }
    if (this.personal) {
      await this.syncPersonal(documentId);
      controls();
      return;
    }
    const index = tree.index();
    const selected = route.initialDocument(index, documentId, layout.view.selected);
    if (selected) {
      if (!index.byId.has(selected)) throw new DocumentApiError(404, { messageId: "documents.unavailable" });
      await surfaces.reader.select(selected, route.consumeEdit());
    } else {
      welcome();
      controls();
    }
  }

  private showLoadFailure(error: unknown) {
    const { t, tree, report, controls } = this.ports;
    const failure = `<div class="project-document-load-error">${empty(t, "documents.unavailable")}${button(t, "common.retry", "reload-workspace")}</div>`;
    setMessageHtml(this.find(this.personal ? "[data-personal-documents]" : "#documentEditor"), failure);
    if (!this.personal && !tree.index().tree.nodes.length)
      setMessageHtml(this.find("#documentTree"), empty(t, "documents.unavailable"));
    report(error);
    controls();
  }

  private async syncPersonal(documentId = "") {
    const { surfaces, tree, report, t } = this.ports;
    const personal = this.personal;
    if (!personal || !this.ready || surfaces.editors.current.saving) return;
    const route = personal.library.readAddress();
    if (!route) return;
    personal.showCategory(documentId ? "document" : route.category);
    if (documentId) {
      if (!tree.index().byId.has(documentId)) {
        report(new DocumentApiError(404, { messageId: "documents.unavailable" }));
        return;
      }
      await surfaces.reader.select(documentId, route.edit);
    } else if (route.asset) {
      await surfaces.reader.openAsset(
        { id: route.asset, project: "personal", title: t("creative.file") },
        route.version,
      );
    } else surfaces.reader.closePersonal(true);
  }

  show(host: HTMLElement, project: string, documentId = "", knowledgeId = "", inProject = false) {
    const { root, route, projects, integrations, surfaces, tree } = this.ports;
    const { editors, reader, featurePanels } = surfaces;
    if (route.isMounted(host, project, inProject)) {
      if (route.embedded) {
        const details = projects().find((item) => item.id === project);
        if (details) integrations.updateProjectHeading(root, details.name);
        if (route.requestedDocument !== documentId && !documentId && editors.current.id) reader.closeProject();
      }
      if (this.personal) void tree.commands.execute(() => this.syncPersonal(documentId));
      else if (route.sources && (knowledgeId || documentId)) void this.load(project, documentId);
      else if (route.requestedDocument !== documentId && documentId) {
        if (!this.ready || !tree.index().byId.has(documentId)) void this.load(project, documentId);
        else void tree.commands.execute(() => reader.select(documentId));
      }
    } else {
      route.mount(host, inProject);
      void this.load(project, documentId);
    }
    featurePanels.showKnowledgeRecord(project, knowledgeId);
  }

  hide() {
    this.clear();
    this.ports.sources.hide();
    this.ports.root.remove();
    this.focusDocument(false);
  }
}
