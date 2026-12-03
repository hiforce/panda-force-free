import type { CreationAssetArtifact } from "../../../shared/creation/contracts.js";
import type { Translate } from "../../../shared/i18n/messages.js";
import { closestElement } from "../../core/dom.js";
import type { DocumentModal } from "../modal.js";
import { copyPersonalDocument } from "../personal-copy.js";
import type { AuthoringAssetDirectory } from "./asset-directory.js";
import type { AuthoringDirectory } from "./directory.js";
import type { AuthoringEditorHost } from "./editor-host.js";
import type { AuthoringFeaturePanels } from "./feature-panels.js";
import { personalCategory } from "./personal-library.js";
import type { AuthoringReader } from "./reader.js";
import type { AuthoringTreeCommands } from "./tree-commands.js";
import type { DocumentTreeMenu } from "./tree-menu.js";
import type { DocumentTreeIndex } from "./tree-model.js";
import type { DocumentTreeSession } from "./tree-session.js";
import type { DocumentTreeView } from "./tree-view.js";
import type { AuthoringWorkspaceLifecycle } from "./workspace-lifecycle.js";
import type { AuthoringWorkspaceRoute } from "./workspace-route.js";

interface AuthoringActionPorts {
  t: Translate;
  modal: DocumentModal;
  projects(): readonly { id: string; name: string }[];
  notice(message: string): void;
  index(): DocumentTreeIndex;
  route: Pick<AuthoringWorkspaceRoute, "capture" | "embedded" | "project">;
  lifecycle: Pick<
    AuthoringWorkspaceLifecycle,
    "personal" | "ready" | "fileMode" | "reload" | "enterSources" | "leaveSources"
  >;
  reader: Pick<AuthoringReader, "closeProject" | "closePersonal" | "openAsset" | "select">;
  editors: Pick<AuthoringEditorHost, "current">;
  directory: Pick<AuthoringDirectory, "set" | "toggleFromReader">;
  menu: Pick<DocumentTreeMenu, "close">;
  session: Pick<DocumentTreeSession, "busy" | "loading" | "pending" | "snapshot" | "refresh">;
  commands: Pick<
    AuthoringTreeCommands,
    "execute" | "choose" | "create" | "createFromTemplate" | "refresh" | "retry" | "showTrash"
  >;
  featurePanels: Pick<AuthoringFeaturePanels, "openKnowledge" | "openCreation">;
  files: Pick<AuthoringAssetDirectory, "follow">;
}

/** Apply workspace commands against the active route and its capabilities. */
export class AuthoringWorkspaceActions {
  constructor(private readonly ports: AuthoringActionPorts) {}

  async run(action: string) {
    const { route, lifecycle, reader, directory, editors, menu, commands } = this.ports;
    switch (action) {
      case "close-project-document":
        if (route.embedded) return reader.closeProject();
        return;
      case "reload-workspace":
        return lifecycle.reload();
      case "close-content": {
        const personal = lifecycle.personal;
        if (personal) {
          reader.closePersonal();
          personal.library.address();
        }
        return;
      }
      case "copy-content":
        return this.copy();
      case "knowledge":
        return this.knowledge();
      case "new-ai":
      case "ai-tasks":
        return this.creation(action === "ai-tasks");
      case "reader-edit":
        directory.set(false);
        editors.current.beginEditing();
        return;
      case "directory":
      case "reader-directory":
        menu.close();
        directory.toggleFromReader();
        return;
      case "directory-close":
      case "directory-dismiss":
        menu.close();
        directory.set(false, true);
        return;
      case "back":
        return lifecycle.leaveSources();
      case "sources":
        lifecycle.enterSources();
        return;
      case "refresh-tree":
        return commands.refresh();
      case "retry-tree":
        return commands.retry();
      case "new-template":
        return commands.createFromTemplate(null);
      case "new":
      case "directory-new":
        return commands.create(null);
      case "new-child":
      case "directory-child":
        return commands.create(editors.current.id);
      case "move-document":
        return commands.choose("move", editors.current.id);
      case "trash-document":
        return commands.choose("trash", editors.current.id);
      case "trash":
        return this.trash();
    }
  }

  private async copy() {
    const { lifecycle, editors, route, modal, t, projects, notice } = this.ports;
    const record = editors.current.record;
    if (!lifecycle.personal || !record) return;
    const current = route.capture();
    if ((await copyPersonalDocument(modal, t, record, projects())) && current() && editors.current.id === record.id)
      notice(t("creative.copyDone"));
  }

  private knowledge() {
    const { lifecycle, directory, featurePanels, route, index, editors } = this.ports;
    if (!lifecycle.fileMode || !lifecycle.ready) return;
    directory.set(false);
    return featurePanels.openKnowledge(route.project, index(), editors.current.id);
  }

  private creation(history: boolean) {
    const { lifecycle, session, directory, featurePanels, route, index, reader, commands } = this.ports;
    if (!lifecycle.fileMode || session.busy || session.loading || session.pending) return;
    directory.set(false);
    return featurePanels.openCreation(route.project, index(), history, {
      treeVersion: () => session.snapshot.version,
      current: route.capture(),
      refresh: () => session.refresh(),
      select: (id) => reader.select(id),
      openArtifact: (artifact) => this.followCreatedAsset(artifact),
      create: (parentId) => commands.execute(() => commands.create(parentId)),
    });
  }

  private async followCreatedAsset(artifact: CreationAssetArtifact) {
    const { lifecycle, files, reader } = this.ports;
    const personal = lifecycle.personal;
    if (!personal) {
      await files.follow(artifact.projectId, artifact.assetId, artifact.version);
      return;
    }
    personal.showCategory(artifact.kind);
    await reader.openAsset(
      { id: artifact.assetId, title: artifact.title, project: artifact.projectId },
      artifact.version,
    );
  }

  private async trash() {
    const { lifecycle, directory, editors, reader, commands } = this.ports;
    const personal = lifecycle.personal;
    directory.set(false);
    if (!personal) return commands.showTrash();
    if (editors.current.saving) return;
    reader.closePersonal(false);
    personal.showCategory("trash");
    personal.library.address();
    personal.library.focusList();
  }
}

interface AuthoringInputPorts {
  root: HTMLElement;
  index(): DocumentTreeIndex;
  render(): void;
  canChange(ids: string[]): boolean;
  actions: Pick<AuthoringWorkspaceActions, "run">;
  editors: Pick<AuthoringEditorHost, "current">;
  lifecycle: Pick<AuthoringWorkspaceLifecycle, "fileMode" | "personal">;
  reader: Pick<AuthoringReader, "opening" | "select" | "closePersonal">;
  directory: Pick<AuthoringDirectory, "set" | "mobile">;
  menu: Pick<DocumentTreeMenu, "open">;
  files: Pick<AuthoringAssetDirectory, "search">;
  commands: Pick<AuthoringTreeCommands, "execute" | "choose">;
  view: Pick<DocumentTreeView, "handleClick" | "handleKey">;
}

/** Delegate tree and reader input once per workspace root. */
export function bindAuthoringWorkspaceInput(ports: AuthoringInputPorts) {
  const { root, view, index, render, files, commands, reader, editors, menu, lifecycle, canChange } = ports;
  const treeCommands: Parameters<DocumentTreeView["handleClick"]>[1] = {
    render,
    resetSearch() {
      root.querySelector<HTMLInputElement>("#documentSearch")!.value = "";
      files.search("");
    },
    select: (id) => void commands.execute(() => reader.select(id)),
    openMenu(id, trigger) {
      menu.open(
        trigger,
        (kind) => void commands.execute(() => commands.choose(kind, id)),
        canChange([id]),
        lifecycle.fileMode,
      );
    },
    move: (id) => void commands.execute(() => commands.choose("move", id)),
  };
  root.addEventListener("click", (event) => {
    const recent = closestElement("[data-project-recent]", event.target)?.dataset.projectRecent;
    if (recent && !reader.opening && !editors.current.saving) {
      void commands.execute(() => reader.select(recent));
      return;
    }
    if (handlePersonalInput(event.target, ports)) return;
    const trigger = closestElement("[data-authoring-action],[data-tree-action]", event.target);
    if (!(trigger instanceof HTMLButtonElement) || trigger.disabled || view.handleClick(trigger, treeCommands)) return;
    closeAuthoringMore(trigger);
    void commands.execute(() => ports.actions.run(trigger.dataset.authoringAction || ""));
  });
  root.addEventListener("keydown", (event) => view.handleKey(event, root, index(), render));
}

function handlePersonalInput(target: EventTarget | null, ports: AuthoringInputPorts) {
  const { root, lifecycle, editors, directory, reader, commands } = ports;
  const item = closestElement("[data-personal-document],[data-personal-category],[data-personal-trash]", target);
  const personal = lifecycle.personal;
  if (!personal || !(item instanceof HTMLButtonElement) || item.disabled || editors.current.saving) return false;
  const id = item.dataset.personalDocument;
  if (id) {
    void commands.execute(() => reader.select(id, false, !!root.querySelector("[data-personal-list]")?.contains(item)));
  } else {
    reader.closePersonal(false);
    directory.set(false);
    personal.showCategory(
      personalCategory(item.dataset.personalCategory ?? "trash"),
      item.dataset.personalTrash === "files",
    );
    personal.library.address();
    if (!item.dataset.personalTrash || directory.mobile.matches) personal.library.focusList();
  }
  return true;
}

function closeAuthoringMore(trigger: HTMLButtonElement) {
  const more = trigger.closest<HTMLDetailsElement>(
    ".document-workspace-more,.creative-reader-more,.project-create-menu",
  );
  if (!more) return;
  more.open = false;
  if (more.matches(".creative-reader-more,.project-create-menu"))
    more.querySelector("summary")?.focus({ preventScroll: true });
}
