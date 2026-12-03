import type { ComposerMount } from "../contracts/workbench.js";
import type { MessageId, Translate } from "../../shared/i18n/messages.js";
import { getBrowserI18n } from "../i18n/index.js";
import { copyPersonalDocument } from "../documents/personal-copy.js";
import { documentTreeApi } from "../documents/authoring/tree-api.js";
import { DocumentModal } from "../documents/modal.js";
import { createLatestRequestGate } from "../core/request-generation.js";
import { CreativeCatalog } from "./catalog.js";
import { CreativeCovers } from "./covers.js";
import type { CreativeFilter } from "./cards.js";
import { CreativeAssetInteractions } from "./asset-interactions.js";
import type { ProjectReadAhead } from "./read-ahead.js";
import { projectCreationPath } from "../../shared/project-creation-route.js";
import { updateProjectHeading } from "../ui/project-overview.js";

import { projectAssetKind } from "./project-gallery.js";
import {
  mountCreativeCatalogControls,
  renderCreativeWorkspaceCards,
  renderCreativeWorkspaceShell,
} from "./workspace-view.js";
import type { ContentProject } from "../contracts/content-project.js";
export type { ContentProject } from "../contracts/content-project.js";

function selectedCategory(): CreativeFilter {
  const kind = new URL(location.href).searchParams.get("kind");
  return (["image", "slides", "web", "video", "file", "trash"].find((item) => item === kind) ||
    "all") as CreativeFilter;
}

type CreativeWorkspaceActions = {
  expandComposer: () => void;
  returnToCatalog: () => void;
  openAsset: (action: "import" | "read" | "copy", id?: string) => Promise<void>;
  refresh: () => Promise<void>;
  selectFilter: (filter: CreativeFilter) => void;
  create: () => Promise<void>;
  open: (id: string) => void;
  copy: (id: string) => Promise<void>;
  more: () => Promise<void>;
  search: (value: string) => void;
};

function bindCreativeWorkspaceEvents(host: HTMLElement, actions: CreativeWorkspaceActions) {
  host.onclick = (event) => {
    const button = (event.target as Element).closest<HTMLElement>("button");
    if (!button) return;
    const menu = button.closest<HTMLDetailsElement>(".project-create-menu");
    if (menu) {
      menu.open = false;
      menu.querySelector("summary")?.focus();
    }
    if (button.hasAttribute("data-project-compose")) actions.expandComposer();
    if (button.hasAttribute("data-project-asset-close")) actions.returnToCatalog();
    if (button.hasAttribute("data-creative-import") || button.hasAttribute("data-project-import"))
      void actions.openAsset("import");
    if (button.dataset.creativeAsset) void actions.openAsset("read", button.dataset.creativeAsset);
    if (button.dataset.creativeCopyAsset) void actions.openAsset("copy", button.dataset.creativeCopyAsset);
    if (button.hasAttribute("data-creative-retry")) void actions.refresh();
    if (button.dataset.creativeFilter) actions.selectFilter(button.dataset.creativeFilter as CreativeFilter);
    if (button.hasAttribute("data-creative-new")) void actions.create();
    if (button.dataset.creativeOpen) actions.open(button.dataset.creativeOpen);
    if (button.dataset.creativeCopy) void actions.copy(button.dataset.creativeCopy);
    if (button.hasAttribute("data-creative-more")) void actions.more();
  };
  host.oninput = (event) => {
    const input = event.target;
    if (input instanceof HTMLInputElement && input.matches("[data-creative-search]")) actions.search(input.value);
  };
}

/** Owns discovery and navigation only. Editors, creation jobs and file copies remain separate services. */
export function createCreativeWorkspace(
  t: Translate,
  identity: string,
  projects: () => ContentProject[],
  navigate: (path: string) => void,
  mountComposer: ComposerMount,
  context = "personal",
  readAhead?: ProjectReadAhead,
) {
  let host: HTMLElement | null = null,
    query = "",
    locale = "";
  const covers = new CreativeCovers(t);
  let scope = "personal";
  let filter: CreativeFilter = "all";
  const mounts = createLatestRequestGate();
  const actions = createLatestRequestGate();
  let actionAddress = "";
  const activeAddress = () => location.pathname + location.search;
  function updateActionAddress() {
    const address = activeAddress();
    if (actionAddress === address) return;
    actionAddress = address;
    actions.next();
  }
  const catalog = new CreativeCatalog((event) => {
    if (event !== "loaded") cards();
    const { capabilities, failed } = catalog.snapshot;
    if (event === "loading") notice(t("documents.loading"));
    if (event === "loaded")
      notice(
        failed
          ? t("creative.assetLoadFailed")
          : capabilities?.originals === false
            ? t("creative.documentOnlyProject")
            : "",
        failed,
      );
    if (event === "pageFailed") notice(t("creative.assetRefreshNeeded"), true);
  }, readAhead);
  let composerExpanded = false;
  let composer: ReturnType<ComposerMount> | null = null;
  const modal = new DocumentModal(t, context === "personal" ? "creativeActionDialog" : "projectCreativeActionDialog");
  const open = (id: string, edit = false) =>
    navigate(
      scope === "personal"
        ? "/documents?" + new URLSearchParams({ project: scope, document: id, ...(edit ? { edit: "1" } : {}) })
        : projectCreationPath(scope, "document", id, edit),
    );
  let workspaceNotice = { text: "", failed: false };
  let assetNotice: { message: MessageId; failed: boolean } | null = null;
  function renderNotice() {
    const { text, failed } =
      assetNotice && !workspaceNotice.failed
        ? { text: t(assetNotice.message), failed: assetNotice.failed }
        : workspaceNotice;
    const el = host?.querySelector<HTMLElement>("[data-creative-status]");
    if (el) {
      el.textContent = text;
      el.dataset.error = String(failed);
    }
  }
  function notice(text: string, failed = false) {
    workspaceNotice = { text, failed };
    renderNotice();
  }
  async function create() {
    const { documents, capabilities, tree } = catalog.snapshot;
    if (documents !== "ready" || !capabilities?.contribute) return;
    const generation = actions.current;
    const address = activeAddress();
    const isCurrent = () => actions.isCurrent(generation) && address === activeAddress();
    try {
      const response = await documentTreeApi.commit({
        id: crypto.randomUUID(),
        projectId: scope,
        treeVersion: tree.version,
        intent: {
          kind: "create",
          title: t("documents.untitled"),
          locale: document.documentElement.lang || "en",
          parentId: null,
        },
      });
      if (isCurrent()) open(response.operation.documentId, true);
    } catch {
      if (isCurrent()) void refresh();
    }
  }
  function cards() {
    if (host)
      renderCreativeWorkspaceCards({
        host,
        t,
        scope,
        filter,
        query,
        selectedAsset: assetInteractions.selectedId,
        composerExpanded,
        catalog: catalog.snapshot,
        covers,
      });
  }
  getBrowserI18n().subscribe(() => {
    if (!host) return;
    locale = document.documentElement.lang;
    composer?.update();
    cards();
    const { failed, documents, assetsLoaded } = catalog.snapshot;
    notice(
      failed ? t("creative.assetLoadFailed") : documents === "loading" || !assetsLoaded ? t("documents.loading") : "",
      failed,
    );
  });
  const refresh = () =>
    catalog.refresh({
      project: scope,
      state: filter === "trash" ? "trashed" : "saved",
      kind: scope === "personal" ? undefined : projectAssetKind(filter),
    });
  const assetInteractions: CreativeAssetInteractions = new CreativeAssetInteractions(t, identity, context, {
    context: () => ({ host, project: scope, filter }),
    findAsset: (id) => catalog.snapshot.assets.find((asset) => asset.id === id),
    navigate,
    refresh,
    render: cards,
    notice: (message, failed = false) => {
      assetNotice = message ? { message, failed } : null;
      renderNotice();
    },
  });
  async function copy(id: string) {
    const document = catalog.snapshot.tree.nodes.find((node) => node.documentId === id)?.document;
    if (!document) return;
    const generation = mounts.current;
    if ((await copyPersonalDocument(modal, t, document, projects())) && mounts.isCurrent(generation))
      notice(t("creative.copyDone"));
  }
  function expandComposer() {
    composerExpanded = true;
    const pane = host?.querySelector<HTMLElement>("[data-system-composer]");
    if (pane) pane.hidden = false;
    composer?.update();
    const prompt = pane?.querySelector<HTMLElement>("textarea");
    if (prompt) prompt.focus();
    else pane?.scrollIntoView({ block: "nearest" });
  }
  function selectFilter(next: CreativeFilter) {
    const previous = filter;
    filter = next;
    if (previous !== filter) {
      actions.next();
      assetInteractions.clearModalNotice();
    }
    catalog.resetLimit();
    if ((previous === "trash") !== (filter === "trash")) void refresh();
    else cards();
  }
  return {
    show(target: HTMLElement, project = "personal") {
      if (
        host === target &&
        scope === project &&
        locale === document.documentElement.lang &&
        target.querySelector(".creative-workspace")
      ) {
        updateActionAddress();
        if (project !== "personal") {
          const details = projects().find((item) => item.id === project);
          if (details) updateProjectHeading(target, details.name);
          for (const menu of target.querySelectorAll<HTMLDetailsElement>("details[open]")) {
            if (menu.matches(".project-create-menu")) menu.open = false;
          }
          const next = selectedCategory();
          if (next !== filter) {
            assetInteractions.clearModalNotice();
            filter = next;
            const picker = target.querySelector<HTMLSelectElement>("#projectCreationCategory");
            if (picker) {
              for (const option of picker.querySelectorAll<HTMLOptionElement>("option[data-legacy]"))
                option.hidden = option.value !== next;
              picker.value = next;
            }
            catalog.resetLimit();
            void refresh();
          }
        }
        composer?.update();
        assetInteractions.follow();
        return;
      }
      const generation = mounts.next();
      actions.next();
      actionAddress = activeAddress();
      catalog.reset(project);
      covers.close();
      assetInteractions.reset();
      modal.close();
      composer?.dispose();
      composer = null;
      scope = project;
      locale = document.documentElement.lang;
      host = target;
      query = "";
      workspaceNotice = { text: "", failed: false };
      filter = project === "personal" ? "all" : selectedCategory();
      composerExpanded = false;
      renderCreativeWorkspaceShell(
        host,
        t,
        scope,
        filter,
        project === "personal" ? undefined : projects().find((item) => item.id === project),
      );
      composer = mountComposer(
        host.querySelector<HTMLElement>("[data-system-composer]")!,
        scope,
        () => {
          if (mounts.isCurrent(generation)) void refresh();
        },
        { activity: context === "personal" },
      );
      mountCreativeCatalogControls(host, t, scope === "personal");
      bindCreativeWorkspaceEvents(host, {
        expandComposer,
        returnToCatalog: () => assetInteractions.returnToCatalog(),
        openAsset: (action, id) => assetInteractions.open(action, id),
        refresh,
        selectFilter,
        create,
        open,
        copy,
        more: () => catalog.more(),
        search(value) {
          query = value;
          cards();
        },
      });
      assetInteractions.bindEscape(host);
      void refresh();
      assetInteractions.follow();
    },
    hide() {
      if (host) {
        host.onclick = null;
        host.oninput = null;
        host.onchange = null;
      }
      mounts.next();
      actions.next();
      catalog.close();
      covers.close();
      assetInteractions.reset();
      host = null;
      composer?.dispose();
      composer = null;
      modal.close();
    },
  };
}
