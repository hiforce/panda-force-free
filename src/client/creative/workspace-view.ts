import type { Translate } from "../../shared/i18n/messages.js";
import { escapeHtml as e } from "../../shared/html.js";
import type { ContentProject } from "../contracts/content-project.js";
import { codexIcon } from "../core/codex-icons.js";
import { localizeAttribute, messageAttributes, messageHtml, setMessageHtml } from "../i18n/index.js";
import { projectOverviewHeading } from "../ui/project-overview.js";
import { creativeCards, type CreativeCard, type CreativeFilter } from "./cards.js";
import type { CreativeCatalogState } from "./catalog.js";
import type { CreativeCovers } from "./covers.js";
import { projectAssetKind, projectGallery, projectGalleryEmpty, projectGalleryLabel } from "./project-gallery.js";
import { projectCreationBody } from "./project-view.js";

export function renderCreativeWorkspaceShell(
  host: HTMLElement,
  t: Translate,
  scope: string,
  filter: CreativeFilter,
  project?: ContentProject,
) {
  const newButton = `<button type="button" class="wb-button" data-creative-new>${codexIcon("plus")}${messageHtml(scope === "personal" ? "creative.new" : "documents.newDocument", {}, t)}</button>`;
  const heading =
    scope === "personal"
      ? `<header class="resource-heading"><div><h1 data-creative-heading>${messageHtml("creative.myWork", {}, t)}</h1><p>${messageHtml("creative.createHint", {}, t)}</p></div><div class="creative-heading-actions">${newButton}</div></header>`
      : projectOverviewHeading(t, scope, project);
  const projectActions = `<div class="project-creation-actions"><details class="project-create-menu"><summary class="wb-button primary">${codexIcon("plus")}${messageHtml("creative.new", {}, t)}</summary><div class="creative-heading-actions"><button type="button" class="wb-button" data-project-compose>${messageHtml("creation.trigger", {}, t)}</button>${newButton}</div></details><button type="button" class="wb-button primary project-gallery-upload" data-project-import hidden ${messageAttributes("aria-label", "creative.assetImport", {}, t)}>${codexIcon("fileInput")}<span>${messageHtml("creative.assetImport", {}, t)}</span></button></div>`;
  const personalList = `<div class="creative-list-heading"><h2 data-creative-library>${messageHtml("creative.recent", {}, t)}</h2><label class="resource-search">${codexIcon("search")}<input type="search" data-creative-search ${messageAttributes("placeholder", "creative.search", {}, t)} ${messageAttributes("aria-label", "creative.search", {}, t)}></label></div><p role="status" data-creative-status></p><div class="creative-grid" data-creative-grid></div><button type="button" class="wb-button" data-creative-more hidden>${messageHtml("templates.loadMore", {}, t)}</button>`;
  const content =
    scope === "personal"
      ? `<div data-system-composer></div>${personalList}`
      : projectCreationBody(
          t,
          scope,
          filter,
          projectActions,
          `<div data-system-composer hidden></div>${projectGallery(t, scope)}`,
        );
  setMessageHtml(
    host,
    `<section class="creative-workspace ${scope === "personal" ? "" : "project-overview project-creation-gallery"}">${heading}${content}</section>`,
  );
}

export function mountCreativeCatalogControls(host: HTMLElement, t: Translate, personal: boolean) {
  const importButton = document.createElement("button");
  importButton.type = "button";
  importButton.className = "wb-button";
  importButton.dataset.creativeImport = "";
  importButton.disabled = true;
  setMessageHtml(importButton, `${codexIcon("fileInput")}${messageHtml("creative.assetImport", {}, t)}`);
  host.querySelector(".creative-heading-actions")!.prepend(importButton);
  const search = host.querySelector<HTMLInputElement>("[data-creative-search]")!;
  localizeAttribute(search, "placeholder", "creative.assetSearchLoaded", {}, t);
  localizeAttribute(search, "aria-label", "creative.assetSearchLoaded", {}, t);
  const filters = document.createElement("nav"),
    retry = document.createElement("button");
  filters.className = "creative-filters";
  filters.setAttribute("aria-label", t("creative.assetContentType"));
  setMessageHtml(
    filters,
    (["all", "document", "image", "video", "slides", "web", "file", "trash"] as const)
      .map(
        (kind) =>
          `<button type="button" class="wb-button" data-creative-filter="${kind}" aria-pressed="${kind === "all"}">${messageHtml(kind === "trash" ? "creative.assetFileTrash" : `creative.${kind}`, {}, t)}</button>`,
      )
      .join(""),
  );
  retry.type = "button";
  retry.className = "wb-button";
  retry.dataset.creativeRetry = "";
  retry.hidden = true;
  setMessageHtml(retry, messageHtml("creative.retry", {}, t));
  if (personal) host.querySelector("[data-creative-grid]")!.before(filters);
  host.querySelector("[data-creative-grid]")!.before(retry);
}

function updateCategoryControls(host: HTMLElement, filter: CreativeFilter, showOriginals: boolean) {
  for (const control of host.querySelectorAll<HTMLElement>("[data-creative-filter]")) {
    const category = control.dataset.creativeFilter ?? "";
    const selected = category === filter;
    if (control instanceof HTMLAnchorElement) {
      if (selected) control.setAttribute("aria-current", "page");
      else control.removeAttribute("aria-current");
      control.hidden = false;
    } else {
      control.setAttribute("aria-pressed", String(selected));
      control.hidden = !showOriginals && ["slides", "web", "trash"].includes(category);
    }
  }
}

function visibleCreativeCards(catalog: Readonly<CreativeCatalogState>, filter: CreativeFilter, query: string) {
  const { tree, assets } = catalog;
  const cards: CreativeCard[] = [
    ...(filter === "all" || filter === "document"
      ? tree.nodes.map((n) => ({ kind: "document" as const, value: n.document }))
      : []),
    ...assets
      .filter(
        (asset) =>
          (filter === "trash" ? ["trashed", "purging"].includes(asset.state) : asset.state === "saved") &&
          (filter === "all" || filter === "trash" || filter === asset.kind),
      )
      .map((value) => ({ kind: "asset" as const, value })),
  ]
    .filter(({ value }) => value.title.toLocaleLowerCase().includes(query.toLocaleLowerCase()))
    .sort((a, b) => b.value.updatedAt - a.value.updatedAt);
  return cards;
}

function updateWorkspaceActions({
  host,
  scope,
  filter,
  selectedAsset,
  composerExpanded,
  catalog,
}: CreativeWorkspaceCards) {
  const { documents, failed, capabilities } = catalog;
  const docsReady = documents === "ready";
  const { contribute = false, originals = true } = capabilities ?? {};
  const capabilitiesLoaded = capabilities !== null;
  host.querySelector<HTMLButtonElement>("[data-creative-new]")!.disabled = !contribute || !docsReady;
  host.querySelector<HTMLButtonElement>("[data-creative-import]")!.disabled = !contribute || !originals;
  host.querySelector<HTMLButtonElement>("[data-creative-import]")!.hidden =
    filter === "trash" || !capabilitiesLoaded || !originals;
  host.querySelector<HTMLButtonElement>("[data-creative-new]")!.hidden = filter === "trash";
  host.querySelector<HTMLButtonElement>("[data-creative-retry]")!.hidden = !failed;
  host.querySelector<HTMLElement>("[data-system-composer]")!.hidden =
    filter === "trash" || (scope !== "personal" && (filter !== "all" || !composerExpanded));
  const projectMenu = host.querySelector<HTMLElement>(".project-create-menu");
  if (projectMenu) projectMenu.hidden = filter !== "all";
  const upload = host.querySelector<HTMLButtonElement>(".project-gallery-upload");
  if (upload) {
    upload.hidden = !projectAssetKind(filter) || !originals;
    upload.disabled = !capabilitiesLoaded || !contribute;
  }
  const trash = host.querySelector<HTMLAnchorElement>("[data-project-trash]");
  if (trash) trash.hidden = filter !== "all" || !originals || Boolean(selectedAsset);
}

type CreativeWorkspaceCards = {
  host: HTMLElement;
  t: Translate;
  scope: string;
  filter: CreativeFilter;
  query: string;
  selectedAsset: string;
  composerExpanded: boolean;
  catalog: Readonly<CreativeCatalogState>;
  covers: CreativeCovers;
};

export function renderCreativeWorkspaceCards(view: CreativeWorkspaceCards) {
  const { host, t, scope, filter, query, selectedAsset, catalog, covers } = view;
  const { cursor, documents, assetsLoaded, failed, capabilities, paging, limit } = catalog;
  const docsLoaded = documents !== "loading";
  const { contribute = false, originals = true } = capabilities ?? {};
  const capabilitiesLoaded = capabilities !== null;
  const list = visibleCreativeCards(catalog, filter, query);
  const grid = host.querySelector<HTMLElement>("[data-creative-grid]")!;
  const layout =
    scope === "personal" || (!selectedAsset && (filter === "image" || filter === "slides")) ? "tiles" : "rows";
  grid.dataset.galleryLayout = layout;
  grid.dataset.galleryCategory = filter;
  const status =
    !docsLoaded || !assetsLoaded
      ? "documents.loading"
      : failed
        ? "creative.assetLoadFailed"
        : cursor
          ? "creative.assetMoreAvailable"
          : query
            ? "creative.assetNoMatches"
            : "";
  setMessageHtml(
    grid,
    creativeCards(t, list.slice(0, limit), scope === "personal", layout, selectedAsset) ||
      (scope !== "personal" && capabilitiesLoaded && !status
        ? projectGalleryEmpty(t, filter, contribute && originals)
        : `<p class="resource-empty">${e(t(status || (filter === "trash" ? "creative.assetTrashEmpty" : "creative.empty")))}</p>`),
  );
  covers.render(grid);
  const more = host.querySelector<HTMLButtonElement>("[data-creative-more]")!;
  more.hidden = list.length <= limit && !cursor;
  more.disabled = paging;
  grid.setAttribute("aria-busy", String(!docsLoaded || !assetsLoaded || paging));
  updateWorkspaceActions(view);
  host.querySelector("[data-creative-library]")!.textContent = t(
    filter === "trash"
      ? "creative.assetFileTrash"
      : scope === "personal"
        ? "creative.assetLibrary"
        : projectGalleryLabel(filter),
  );
  updateCategoryControls(host, filter, capabilitiesLoaded && originals);
}
