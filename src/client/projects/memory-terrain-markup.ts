import { escapeHtml as escape } from "../../shared/html.js";
import type { MessageId, Translate } from "../../shared/i18n/messages.js";
import type { MemoryTerrain, MemoryTerrainPlace } from "../../shared/project-memory/contracts.js";
import { memoryDisplayName } from "../../shared/project-memory/language.js";
import { codexIcon } from "../core/codex-icons.js";
import { messageHtml } from "../i18n/index.js";
import { memoryMapLayouts, type MemoryBrowse, type MemoryMapLayout } from "./memory-source-link.js";
import {
  memoryPlaceScope,
  memoryPlaceTitle,
  memoryTerrainAction,
  visibleMemoryPlaceScope,
} from "./memory-terrain-detail.js";

const mapNames = {
  atlas: "projects.memoryAtlas",
  classic: "projects.memoryMapNetwork",
  timeline: "projects.memoryMapTimeline",
  focus: "projects.memoryMapFocus",
} as const;
const filters = {
  all: "projects.memoryMapAllLinks",
  dependency: "projects.memoryMapDependencies",
  source: "projects.memoryRelationSameSource",
} as const;
export type MemoryTerrainFilter = keyof typeof filters;

/** The terrain graph and evidence list render the same snapshot with distinct controls. */
export function createMemoryTerrainMarkup(t: Translate) {
  const m = (key: MessageId) => messageHtml(key, {}, t);
  const markerTimeFormat = new Intl.DateTimeFormat(document.documentElement.lang || undefined, {
    month: "numeric",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  });
  function controls(layout: MemoryMapLayout) {
    return `<label class="wb-field memory-map-layout-switch"><span class="sr-only">${m("projects.memoryMapLayout")}</span>
      <select class="wb-select" data-memory-layout>${memoryMapLayouts
        .map((key) => `<option value="${key}"${layout === key ? " selected" : ""}>${m(mapNames[key])}</option>`)
        .join("")}</select></label>`;
  }
  function filterControls(layout: MemoryMapLayout, filter: MemoryTerrainFilter, hops: 1 | 2) {
    if (layout === "focus") {
      return `<div class="memory-map-hops" role="group" aria-label="${escape(t("projects.memoryMapDepth"))}">
        ${([1, 2] as const).map((value) => `<button type="button" class="wb-button" data-memory-hops="${value}" aria-pressed="${value === hops}">${m(value === 1 ? "projects.memoryMapOneHop" : "projects.memoryMapTwoHops")}</button>`).join("")}
        </div>`;
    }
    return `<label class="wb-field memory-map-filter" data-memory-filter-active="${filter !== "all"}">
      <span class="memory-map-filter-icon" aria-hidden="true">${codexIcon("slidersHorizontal")}</span><span class="sr-only">${m("projects.memoryMapLinkFilter")}</span>
      <select class="wb-select" data-memory-filter>${Object.entries(filters)
        .map(([key, label]) => `<option value="${key}"${filter === key ? " selected" : ""}>${m(label)}</option>`)
        .join("")}</select></label>`;
  }

  function graph(
    data: MemoryTerrain,
    layout: Exclude<MemoryMapLayout, "atlas">,
    filter: MemoryTerrainFilter,
    hops: 1 | 2,
    practicing: boolean,
  ) {
    const marker = ({ entry, depth, time }: MemoryTerrainPlace) => {
      const title = memoryPlaceTitle(entry);
      const scope = visibleMemoryPlaceScope(t, entry, data);
      const label = scope ? `${title} · ${scope}` : title;
      const date =
        layout === "timeline" && time
          ? `<small><time datetime="${new Date(time.at).toISOString()}">${escape(markerTimeFormat.format(time.at))}</time></small>`
          : scope
            ? `<small>${escape(scope)}</small>`
            : "";
      const icon = layout === "timeline" ? "clock" : depth === 0 ? "compass" : "gitBranch";
      return `<button type="button" class="memory-terrain-marker" data-memory-place="${escape(entry.id)}"
         ${depth === undefined ? "" : `data-memory-depth="${depth}"`} aria-label="${escape(label)}" title="${escape(label)}" aria-pressed="false">
         <span class="memory-terrain-pin" aria-hidden="true">${codexIcon(icon)}</span><span class="memory-terrain-label" data-i18n-ignore>
         <span class="memory-terrain-title">${escape(title)}</span>${date}</span></button>`;
    };
    const page = data.plates.indexOf(data.plate ?? "");
    const paging =
      data.plates.length > 1
        ? `<div class="memory-map-pages">
         ${memoryTerrainAction("page-prev", "chevronLeft", t("projects.memoryTerrainPreviousPage"), page <= 0)}
         <span aria-live="polite">${messageHtml("projects.pagePosition", { page: page + 1, pages: data.plates.length }, t)}</span>
         ${memoryTerrainAction("page-next", "chevronRight", t("projects.memoryTerrainNextPage"), page >= data.plates.length - 1)}</div>`
        : "";
    return `<div class="memory-terrain-controls" data-terrain-view="terrain">
        <div class="memory-map-controls">${controls(layout)}${filterControls(layout, filter, hops)}</div>
        <div class="memory-terrain-actions">
        ${memoryTerrainAction("practice", "circleHelp", t(practicing ? "projects.memoryTerrainEndPractice" : "projects.memoryTerrainPractice"), false, practicing)}
        ${memoryTerrainAction("next", "chevronRight", t("projects.memoryTerrainNext"))}</div>${paging}</div>
        <div class="memory-terrain-layout" data-memory-arrangement="${layout === "classic" ? "network" : layout}">
        <div class="memory-terrain-scene" role="group" aria-label="${escape(t(mapNames[layout]))}">
         <canvas aria-hidden="true"></canvas>
         ${data.places.map(marker).join("")}
         <div class="memory-map-legend">
          <span>${m("projects.memoryMapContentLink")}</span><span>${m("projects.memoryRelationSameSource")}</span>
         </div></div>
         <aside class="memory-place-detail" aria-live="polite" data-memory-place-detail></aside></div>`;
  }

  function flow(data: MemoryTerrain, browse: MemoryBrowse) {
    const { topic, plate } = browse;
    const topicOptions = data.topics
      .map(
        ({ id, name, title }) =>
          `<option value="${id}"${id === topic ? " selected" : ""} data-i18n-ignore>${escape(title ?? memoryDisplayName(name))}</option>`,
      )
      .join("");
    const plateOptions = data.plates
      .map((id, index) => `<option value="${id}"${id === plate ? " selected" : ""}>${index + 1}</option>`)
      .join("");
    const selectors = `<label class="wb-field"><span class="sr-only">${m("projects.memoryTerrainTopic")}</span>
      <select class="wb-select" data-memory-topic>${topicOptions}</select></label>${
        data.plates.length > 1
          ? `<label class="wb-field"><span class="sr-only">${m("projects.memoryTerrainPlate")}</span><select class="wb-select" data-memory-plate>${plateOptions}</select></label>`
          : ""
      }`;
    return `<div class="memory-terrain-controls" data-terrain-view="evidence">${selectors}</div>
      <div class="memory-evidence-scopes">${data.places
        .map(
          ({ entry }) =>
            `<button type="button" class="wb-button" data-memory-place="${escape(entry.id)}" data-i18n-ignore aria-pressed="false">${escape(memoryPlaceScope(t, entry))}</button>`,
        )
        .join("")}</div><div data-memory-place-detail aria-live="polite"></div>`;
  }

  return { controls, graph, flow };
}
