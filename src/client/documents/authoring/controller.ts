import { renderNoticeBanner } from "../../ui/notice-banner.js";
import type { Translate } from "../../../shared/i18n/messages.js";
import type { DocumentRecord } from "../../../shared/documents/contracts.js";
import { setMessageHtml, localizeText, errorText, getBrowserI18n } from "../../i18n/index.js";

import type { DocumentPublicationActions } from "../action-port.js";
import { DocumentModal } from "../modal.js";
import { DocumentDialogs } from "../dialogs.js";
import { DocumentApiError } from "../api.js";
import { empty } from "../views.js";
import { authoringWelcome } from "./views.js";
import { documentTreeApi } from "./tree-api.js";
import { DocumentTreeSession } from "./tree-session.js";
import { treeRecovery } from "./tree-recovery.js";
import { DocumentTreeIndex } from "./tree-model.js";
import { DocumentTreeView } from "./tree-view.js";
import { DocumentTreeActions } from "./tree-actions.js";
import { AuthoringTreeCommands } from "./tree-commands.js";
import { DocumentTreeMenu } from "./tree-menu.js";
import { DocumentTreeTrash } from "./trash.js";
import { AuthoringDirectory } from "./directory.js";
import { AuthoringEditorHost } from "./editor-host.js";
import { AuthoringHeader } from "./header.js";
import { AuthoringControls } from "./controls.js";
import { AuthoringAssetDirectory } from "./asset-directory.js";
import { DocumentTemplatePicker } from "./template-picker.js";
import { AuthoringFeaturePanels } from "./feature-panels.js";
import type { AuthoringIntegrations } from "./integrations.js";
import { AuthoringReader } from "./reader.js";
import { AuthoringWorkspaceRoute } from "./workspace-route.js";
import { AuthoringWorkspaceLifecycle } from "./workspace-lifecycle.js";
import { AuthoringWorkspaceActions, bindAuthoringWorkspaceInput } from "./workspace-actions.js";

/** The workspace coordinates feature lifetimes. Tree, source editing and connected sources own separate state. */
export function createProjectDocumentWorkspace(options: {
  t: Translate;
  identityKey: string;
  sources: { show(host: HTMLElement, project: string): void; hide(): void };
  publishing: DocumentPublicationActions;
  projects: () => readonly { id: string; name: string }[];
  integrations: AuthoringIntegrations;
  onDocumentFocusChanged?: (active: boolean) => void;
}) {
  const { t, integrations } = options,
    root = document.createElement("section");
  root.className = "documents-workspace project-document-authoring";
  const get = <T extends HTMLElement>(selector: string) => root.querySelector<T>(selector);
  const route = new AuthoringWorkspaceRoute(root);
  let index = new DocumentTreeIndex({ projectId: "", version: 0, nodes: [] });
  const modal = new DocumentModal(t, "authoringDocumentDialog"),
    dialogs = new DocumentDialogs(t, modal),
    menu = new DocumentTreeMenu(t),
    view = new DocumentTreeView(t, options.identityKey);
  const directory = new AuthoringDirectory(root, controls);
  const header = new AuthoringHeader(root, t);
  const controlView = new AuthoringControls(root, t, header, (active) => lifecycle.focusDocument(active));
  const files = new AuthoringAssetDirectory(
    t,
    integrations.assets,
    () => {
      if (directory.mobile.matches && root.classList.contains("directory-open")) directory.set(false, true);
      menu.close();
      directory.cancelDrag();
    },
    (asset) => void reader.openAsset(asset, asset.version, true),
    (available) => lifecycle.personal?.library.setImportAvailable(available),
  );
  const session = new DocumentTreeSession(documentTreeApi, treeRecovery(options.identityKey), renderTree, report);
  const onSaved = (record: DocumentRecord) => {
    session.update(record);
    notice("");
  };
  const editors = new AuthoringEditorHost({
    t,
    identityKey: options.identityKey,
    modal,
    dialogs,
    publishing: options.publishing,
    callbacks: { saved: onSaved, failed: report, changed: controls },
  });
  const actions = new DocumentTreeActions(t, modal, session, canChange, (result, kind) =>
    commands.completed(result, kind),
  );
  const templatePicker = new DocumentTemplatePicker(t, integrations.templates);
  const featurePanels = new AuthoringFeaturePanels(t, integrations, () => route.project);
  const trash = new DocumentTreeTrash(t, session, (result) => commands.completed(result, "restore"), report);
  const reader = new AuthoringReader({
    root,
    t,
    editors,
    directory,
    context() {
      return {
        projectId: route.project,
        index,
        embedded: route.embedded,
        personal: lifecycle.personal,
        ready: lifecycle.ready,
        current: route.capture(),
      };
    },
    beforeDocument() {
      menu.close();
      trash.close();
      controls();
    },
    controls,
    commitDocument(id, fromList) {
      view.remember(id);
      view.reveal(index, id);
      address(id, fromList);
    },
    closeDocument() {
      address("");
      showDocumentWelcome();
      renderTree();
    },
    renderTree,
    report,
  });
  const commands: AuthoringTreeCommands = new AuthoringTreeCommands({
    root,
    route,
    session,
    reader,
    editors,
    directory,
    menu,
    view,
    files,
    actions,
    templatePicker,
    trash,
    fileMode: () => lifecycle.fileMode,
    personal: () => !!lifecycle.personal,
    address,
    reindex: () => (index = new DocumentTreeIndex(session.snapshot)),
    render: renderTree,
    welcome: showDocumentWelcome,
    clearNotice: () => notice(""),
    restoredToRoot() {
      notice(t("documents.restoredToRoot"));
      localizeText(get("#documentNotice"), "documents.restoredToRoot", undefined, t);
    },
    report,
  });
  const lifecycle: AuthoringWorkspaceLifecycle = new AuthoringWorkspaceLifecycle({
    root,
    t,
    identityKey: options.identityKey,
    route,
    integrations,
    sources: options.sources,
    projects: options.projects,
    layout: { directory, view, header, files, menu },
    surfaces: { editors, reader, dialogs, templatePicker, trash, featurePanels },
    tree: { session, commands, index: () => index },
    renderTree,
    controls,
    welcome: showDocumentWelcome,
    onDocumentFocusChanged: options.onDocumentFocusChanged,
    report,
  });
  function notice(message: string, failed = false) {
    renderNoticeBanner(get("#documentNotice"), message, { error: failed, hideWhenEmpty: true });
  }
  function report(error: unknown) {
    if (root.isConnected && !route.sources)
      notice(errorText(error instanceof DocumentApiError ? error.payload : null, t, "documents.unavailable"), true);
  }
  function canChange(ids: string[]) {
    return !ids.includes(editors.current.id) || (!editors.current.changed && !editors.current.saving);
  }
  function controls() {
    controlView.update({
      fileMode: lifecycle.fileMode,
      sourceView: route.sources,
      embedded: route.embedded,
      workspaceReady: lifecycle.ready,
      opening: reader.opening,
      personal: !!lifecycle.personal,
      mobile: directory.mobile.matches,
      recordOpen: !!editors.current.record,
      editing: editors.current.editing,
      saving: editors.current.saving,
      selected: index.byId.has(editors.current.id),
      canTrash: () => canChange([editors.current.id]),
      titles: index.ancestors(editors.current.id).map((node) => node.document.title),
      busy: session.busy,
      loading: session.loading,
      pending: !!session.pending,
    });
  }
  function renderTree() {
    if (route.sources) return;
    index = new DocumentTreeIndex(session.snapshot);
    const personal = lifecycle.personal;
    if (personal) {
      personal.renderDocuments(index, session.loading, !lifecycle.ready || session.busy || reader.opening);
      controls();
      return;
    }
    const host = get("#documentTree");
    if (host) {
      const top = host.scrollTop,
        active = document.activeElement;
      const fileFocus = active instanceof HTMLElement && files.element.contains(active) ? active : null;
      if (session.loading && !index.tree.nodes.length) setMessageHtml(host, empty(t, "documents.loading"));
      else
        view.render(
          host,
          index,
          editors.current.id,
          session.busy || session.loading || !!session.pending || reader.opening,
        );
      host.append(files.element);
      host.scrollTop = top;
      fileFocus?.focus({ preventScroll: true });
    }
    controls();
  }
  function address(id: string, fromList = false) {
    const personal = lifecycle.personal;
    if (personal) return personal.library.address(id, "", undefined, fromList);
    route.addressDocument(id);
  }
  function showDocumentWelcome() {
    setMessageHtml(get("#documentEditor"), authoringWelcome(t, route.embedded, index.tree.nodes));
  }
  const workspaceActions = new AuthoringWorkspaceActions({
    t,
    modal,
    projects: () => options.projects(),
    notice,
    index: () => index,
    route,
    lifecycle,
    reader,
    editors,
    directory,
    menu,
    session,
    commands,
    featurePanels,
    files,
  });
  bindAuthoringWorkspaceInput({
    root,
    index: () => index,
    render: renderTree,
    canChange,
    actions: workspaceActions,
    editors,
    lifecycle,
    reader,
    directory,
    menu,
    files,
    commands,
    view,
  });
  window.addEventListener("pagehide", () => editors.current.flush());
  getBrowserI18n().subscribe(() => {
    if (lifecycle.personal && root.isConnected) renderTree();
    if (route.embedded && root.isConnected && get(".project-document-welcome")) showDocumentWelcome();
  });
  return {
    show: (...args: Parameters<AuthoringWorkspaceLifecycle["show"]>) => lifecycle.show(...args),
    hide: () => lifecycle.hide(),
  };
}
