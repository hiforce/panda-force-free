import {
  isProjectMemoryScope,
  type MemoryEntry,
  type MemoryIndexStatus,
} from "../../shared/project-memory/contracts.js";
import { memoryDisplayName } from "../../shared/project-memory/language.js";
import { escapeHtml as escape } from "../../shared/html.js";
import type { MessageId, MessageParameters, Translate } from "../../shared/i18n/messages.js";
import type { MemoryMaterialSearchPage } from "../../shared/project-memory/materials.js";
import type { ContentProject } from "../contracts/content-project.js";
import { codexIcon } from "../core/codex-icons.js";
import { messageAttributes, messageHtml, setMessageHtml } from "../i18n/index.js";
import { projectOverviewHeading } from "../ui/project-overview.js";
import { memoryMaterialLocationLabel } from "./memory-package-materials.js";
import type { createMemoryRecordHistory } from "./memory-record-history.js";

export function createMemoryViewLayout(t: Translate) {
  const m = (id: Extract<keyof MessageParameters, `projects.memory${string}`> | "common.save" | "common.retry") =>
    messageHtml(id, {}, t);
  const toolbarButton = (label: MessageId, icon: string, state: string) =>
    `<button type="button" class="wb-button memory-toolbar-button" ${state}
        ${messageAttributes("aria-label", label, {}, t)} ${messageAttributes("data-tooltip", label, {}, t)}>
        ${codexIcon(icon)}<span class="memory-toolbar-label">${messageHtml(label, {}, t)}</span></button>`;

  function mount(host: HTMLElement, id: string, project: ContentProject | undefined, member: boolean) {
    if (member) {
      setMessageHtml(
        host,
        `<section class="project-overview project-memory-view">${projectOverviewHeading(
          t,
          id,
          project,
          "",
          "memory",
        )}<section class="project-team-memory" data-memory-team></section></section>`,
      );
    } else {
      setMessageHtml(
        host,
        `<section class="project-overview project-memory-view">${projectOverviewHeading(t, id, project, "", "memory")}
        <header class="project-section-heading project-memory-header"><h2>${m("projects.memory")}</h2>
        <div class="memory-toolbar" role="group" ${messageAttributes("aria-label", "projects.memory", {}, t)}>
          <div class="memory-toolbar-group">
            ${toolbarButton("projects.memoryTopicView", "folderOpen", 'data-memory-mode="topics" aria-pressed="false"')}
            ${toolbarButton("projects.memoryTerrain", "compass", 'data-memory-mode="terrain" aria-pressed="true"')}
            ${toolbarButton("projects.memoryTerrainEvidence", "gitBranch", 'data-memory-mode="evidence" aria-pressed="false"')}
            ${toolbarButton("projects.memoryTerrainRecords", "list", 'data-memory-mode="records" aria-pressed="false"')}
          </div>
          <div class="memory-toolbar-group">
            <a class="wb-button memory-toolbar-button" href="/settings/memory-settings?project=${encodeURIComponent(id)}"
              ${messageAttributes("aria-label", "projects.memorySettings", {}, t)}
              ${messageAttributes("data-tooltip", "projects.memorySettings", {}, t)}>
              ${codexIcon("slidersHorizontal")}<span class="memory-toolbar-label">${m("projects.memorySettings")}</span></a>
          </div>
        </div></header>
        <div data-memory-topics hidden></div><div data-memory-terrain></div>
        <div data-memory-records hidden>
        <div class="project-memory-search">
          <div class="memory-package-buttons">
            ${toolbarButton("projects.memoryPackageImportTitle", "arrowUp", 'data-memory-packages-import aria-haspopup="dialog"')}
            ${toolbarButton("projects.memoryPackageExportTitle", "download", 'data-memory-packages-export aria-haspopup="dialog"')}
          </div>
          <form role="search" class="wb-form" data-memory-search>
            <label class="wb-field"><span class="sr-only">${m("projects.memorySearch")}</span>
            <input type="search" maxlength="160" ${messageAttributes("placeholder", "projects.memorySearch", {}, t)}></label>
            <button class="wb-button" type="submit">${m("projects.memorySearchSubmit")}</button>
          </form>
          <details data-memory-index hidden><summary data-memory-index-state></summary>
            <p class="wb-help" data-memory-index-cleanup hidden>${m("projects.memorySearchCleanup")}</p>
            <div><button class="wb-button" type="button" data-memory-index-refresh>${m("projects.memorySearchRefresh")}</button>
            <button class="wb-button" type="button" data-memory-index-rebuild>${m("projects.memorySearchRebuild")}</button></div>
          </details>
        </div>
        <p data-memory-status role="status"></p><button type="button" class="wb-button" data-memory-retry hidden>${m("common.retry")}</button>
        <section class="project-team-memory" data-memory-team></section>
        <section class="project-memory-material-results" data-memory-materials hidden></section>
        <h3 class="memory-personal-heading">${m("projects.memoryPersonalTitle")}</h3>
        <div class="project-memory-list" data-memory-entries></div><button type="button" class="wb-button" data-memory-more hidden>${m("projects.memoryMore")}</button>
        </div>
      </section>`,
      );
    }
    return host.querySelector<HTMLElement>(".project-memory-view")!;
  }

  function renderEntries(
    section: HTMLElement | undefined,
    {
      entries,
      materials,
      search,
      offset,
      sourceList,
      recordHistory,
    }: {
      entries: MemoryEntry[];
      materials: MemoryMaterialSearchPage | undefined;
      search: string;
      offset: number | null;
      sourceList: (entry: MemoryEntry) => string;
      recordHistory: ReturnType<typeof createMemoryRecordHistory>;
    },
  ) {
    const list = section?.querySelector<HTMLElement>("[data-memory-entries]");
    if (!list) return;
    const openHistory = recordHistory.expanded(list);
    const openSources = new Set(
      [...list.querySelectorAll<HTMLDetailsElement>("[data-memory-sources][open]")].map(
        (detail) => detail.dataset.memorySources,
      ),
    );
    recordHistory.cancel();
    setMessageHtml(
      list,
      entries
        .filter(({ state }) => state !== "conflict")
        .map(
          (entry) =>
            `<article class="project-memory-entry"><header><h3 data-i18n-ignore>${escape(entry.title ?? memoryDisplayName(entry.key))}</h3>${isProjectMemoryScope(entry.scope) ? "" : `<span data-i18n-ignore>${escape(entry.scope)}</span>`}</header>
      <p>${entry.value === null ? m("projects.memoryHistoryWithdrawn") : `<code data-i18n-ignore>${escape(entry.value)}</code>`}</p>
      ${
        entry.state === "active" && entry.sources.length && !entry.episode
          ? `<button type="button" class="wb-button memory-team-action" data-memory-team-publish="${escape(entry.id)}"
        ${messageAttributes("aria-label", "projects.memoryTeamPreview", {}, t)} ${messageAttributes("data-tooltip", "projects.memoryTeamPreview", {}, t)}>
        ${codexIcon("arrowUpRight")}<span class="memory-team-action-label">${m("projects.memoryTeamPreview")}</span></button>`
          : ""
      }
      ${entry.state === "active" ? toolbarButton("projects.memoryMapOpenEntry", "gitBranch", `data-memory-map-entry="${escape(entry.id)}"`) : ""}
      ${entry.sources.length || entry.packages?.length || entry.manual?.length ? `<details data-memory-sources="${escape(entry.id)}"${openSources.has(entry.id) ? " open" : ""}><summary>${m("projects.memorySources")}</summary>${sourceList(entry)}</details>` : ""}
      ${recordHistory.markup(entry)}</article>`,
        )
        .join("") ||
        (materials?.hits.length
          ? ""
          : `<p>${m(search ? "projects.memorySearchEmpty" : "projects.memoryPersonalEmpty")}</p>`),
    );
    recordHistory.bind(list, openHistory);
    section!.querySelector<HTMLButtonElement>("[data-memory-more]")!.hidden = offset === null;
  }
  function renderMaterials(section: HTMLElement | undefined, materials: MemoryMaterialSearchPage | undefined) {
    const panel = section?.querySelector<HTMLElement>("[data-memory-materials]");
    if (!panel) return;
    panel.hidden = !materials;
    if (!materials) return setMessageHtml(panel, "");
    const state =
      materials.state === "pending"
        ? "projects.memoryMaterialIndexing"
        : materials.state === "unavailable"
          ? "projects.memoryMaterialIndexUnavailable"
          : null;
    setMessageHtml(
      panel,
      `<h3>${m("projects.memoryMaterialTitle")}</h3>
      ${
        state
          ? `<div class="memory-material-progress"><p role="status">${m(state)}</p>${toolbarButton(
              materials.state === "pending" ? "projects.memorySearchRefresh" : "common.retry",
              "refreshCw",
              "data-material-search-refresh",
            )}</div>`
          : ""
      }
      ${
        materials.hits.length
          ? `<ul>${materials.hits
              .map(
                (hit, index) => `<li>
        <button type="button" class="memory-material-link" data-material-search-result="${index}" aria-haspopup="dialog" data-i18n-ignore>${escape(hit.material.title)}</button>
        <small><span data-i18n-ignore>${escape(hit.file.name)}</span>${
          hit.location ? ` · ${escape(memoryMaterialLocationLabel(t, hit.location))}` : ""
        }</small>
        ${hit.excerpt ? `<p>${hit.recognition === "ocr" ? `<small>${m("projects.memoryMaterialRecognizedText")}</small> ` : ""}<span data-i18n-ignore>${escape(hit.excerpt)}</span></p>` : ""}
      </li>`,
              )
              .join("")}</ul>`
          : state
            ? ""
            : `<p>${m("projects.memoryMaterialSearchEmpty")}</p>`
      }`,
    );
  }
  function renderIndex(section: HTMLElement, index: MemoryIndexStatus | undefined) {
    const toggle = section.querySelector<HTMLDetailsElement>("[data-memory-index]")!;
    toggle.hidden = !index;
    if (!index) return;
    const headline = toggle.querySelector<HTMLElement>("[data-memory-index-state]")!;
    const detail = toggle.querySelector<HTMLElement>("[data-memory-index-cleanup]")!;
    const label = index.fallback
      ? "projects.memorySearchLocalFallback"
      : index.state === "pending"
        ? "projects.memorySearchPending"
        : index.state === "unavailable"
          ? "projects.memorySearchUnavailable"
          : index.backend === "local"
            ? "projects.memorySearchLocal"
            : "projects.memorySearchElastic";
    setMessageHtml(headline, m(label));
    detail.hidden = !index.cleanupPending;
  }

  return { mount, renderEntries, renderMaterials, renderIndex };
}
