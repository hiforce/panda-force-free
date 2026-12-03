import { memoryAtlasTopics } from "../../shared/project-memory/atlas.js";
import { escapeHtml as escape } from "../../shared/html.js";
import type { MessageId, Translate } from "../../shared/i18n/messages.js";
import { codexIcon } from "../core/codex-icons.js";
import { requireElement } from "../core/dom.js";
import { messageAttributes, messageHtml, setMessageHtml } from "../i18n/index.js";
import {
  atlasGroups,
  atlasPeriods,
  type AtlasGroup,
  type AtlasKind,
  type AtlasLayout,
  type AtlasNode,
  type MemoryAtlasState,
} from "./memory-atlas-model.js";

const copy = {
  topic: "projects.memoryAtlasGroupTopic",
  kind: "projects.memoryAtlasGroupKind",
  time: "projects.memoryAtlasGroupTime",
  location: "projects.memoryAtlasGroupLocation",
  none: "projects.memoryAtlasGroupNone",
  people: "projects.memoryAtlasPeople",
  food: "projects.memoryAtlasFood",
  clothing: "projects.memoryAtlasClothing",
  home: "projects.memoryAtlasHome",
  travel: "projects.memoryAtlasTravel",
  work: "projects.memoryAtlasWork",
  interests: "projects.memoryAtlasInterests",
  other: "projects.memoryAtlasOther",
  person: "projects.memoryAtlasPerson",
  place: "projects.memoryAtlasPlace",
  event: "projects.memoryAtlasEvent",
  organization: "projects.memoryAtlasOrganization",
  project: "common.project",
  document: "projects.memoryAtlasDocument",
  artifact: "projects.memoryAtlasArtifact",
  fact: "projects.memoryAtlasFact",
  decision: "projects.memoryAtlasDecision",
  preference: "projects.memoryAtlasPreference",
  episode: "projects.memoryAtlasEpisode",
  week: "projects.memoryAtlasLastWeek",
  month: "projects.memoryAtlasMonthBand",
  quarter: "projects.memoryAtlasQuarterBand",
  older: "projects.memoryAtlasOlder",
  future: "projects.memoryAtlasUpcoming",
  unknown: "projects.memoryAtlasUndated",
} as const;

const icons: Partial<Record<AtlasKind, string>> = {
  person: "userRound",
  place: "pin",
  event: "clock",
  project: "folder",
  document: "file",
  artifact: "image",
  decision: "check",
  preference: "sparkles",
  episode: "clock",
  organization: "command",
};

export function mountAtlasFrame(
  host: HTMLElement,
  t: Translate,
  nodes: readonly AtlasNode[],
  state: MemoryAtlasState,
  layoutControl: string,
) {
  const m = (key: MessageId) => messageHtml(key, {}, t);
  const option = (key: string, label: MessageId, value: string) =>
    `<option data-pf-message="${label}" value="${key}"${value === key ? " selected" : ""}>${escape(t(label))}</option>`;
  const select = (field: string, label: MessageId, options: string, hidden = false) =>
    `<label class="wb-field"><span${hidden ? ' class="sr-only"' : ""}>${m(label)}</span><select class="wb-select" data-atlas-${field}>${options}</select></label>`;
  const button = (action: string, glyph: string, title: MessageId, text = false) =>
    `<button class="wb-button" type="button" data-atlas-action="${action}" ${messageAttributes("title", title, {}, t)} ${messageAttributes("aria-label", title, {}, t)}>
    ${codexIcon(glyph)}${text ? `<span>${m(title)}</span>` : ""}</button>`;
  const kindMessage = (kind: AtlasKind) => (kind === "topic" ? "projects.memoryAtlasTopic" : copy[kind]);
  const kinds = [...new Set(nodes.map(({ atlas }) => atlas.kind))].sort((a, b) =>
    t(kindMessage(a)).localeCompare(t(kindMessage(b))),
  );
  const topics = new Set(nodes.flatMap(({ atlas }) => atlas.topics));
  const kindsOptions =
    option("", "projects.memoryAtlasAll", state.filters.kind) +
    kinds.map((kind) => option(kind, kindMessage(kind), state.filters.kind)).join("");
  const topicsOptions =
    option("", "projects.memoryAtlasAll", state.filters.topic) +
    memoryAtlasTopics
      .filter((topic) => topics.has(topic))
      .map((topic) => option(topic, copy[topic], state.filters.topic))
      .join("");
  const locations = nodes
    .filter(({ entry }) => entry.entity === "place")
    .sort((a, b) => a.title.localeCompare(b.title, document.documentElement.lang || undefined));
  const locationNames = new Map(locations.map(({ entry, title }) => [entry.id, title]));
  const locationOptions =
    option("", "projects.memoryAtlasAll", state.filters.location) +
    locations
      .map(({ entry, title, atlas }) => {
        const group =
          atlas.locationGroup && atlas.locationGroup !== entry.id ? locationNames.get(atlas.locationGroup) : "";
        return `<option data-i18n-ignore value="${escape(entry.id)}"${state.filters.location === entry.id ? " selected" : ""}>${escape(group ? title + " · " + group : title)}</option>`;
      })
      .join("");
  const periodOptions =
    option("", "projects.memoryAtlasAll", state.filters.period) +
    atlasPeriods
      .map((period) =>
        option(
          period,
          period === "month"
            ? "projects.memoryAtlasLastMonth"
            : period === "quarter"
              ? "projects.memoryAtlasLastQuarter"
              : copy[period],
          state.filters.period,
        ),
      )
      .join("");
  const relationOptions = [
    option("all", "projects.memoryMapAllLinks", state.filters.relations),
    option("semantic", "projects.memoryMapContentLink", state.filters.relations),
    option("source", "projects.memoryRelationSameSource", state.filters.relations),
  ].join("");
  setMessageHtml(
    host,
    `<div class="memory-atlas-toolbar">
    <div class="memory-atlas-layout-control">${layoutControl}</div>
    <form role="search" class="memory-atlas-search" data-atlas-search>
      <label class="sr-only" for="memory-atlas-query">${m("projects.memoryAtlasSearch")}</label>
      ${codexIcon("search")}<input class="wb-input" id="memory-atlas-query" type="search" autocomplete="off" enterkeyhint="search" value="${escape(state.filters.query)}" ${messageAttributes("placeholder", "projects.memoryAtlasSearch", {}, t)}>
    </form>
    ${select("group", "projects.memoryAtlasArrange", atlasGroups.map((key) => option(key, copy[key], state.group)).join(""), true)}
    ${button("filters", "slidersHorizontal", "projects.memoryAtlasFilters", true)}
    ${button("focus", "gitBranch", "projects.memoryAtlasFocus", true)}
  </div>
  <section class="memory-atlas-filters" data-atlas-filters-panel hidden>
    ${select("kind", "projects.memoryAtlasType", kindsOptions)}
    ${select("topic", "projects.memoryAtlasTopic", topicsOptions)}
    ${select("period", "projects.memoryAtlasTime", periodOptions)}
    ${select("location", "projects.memoryAtlasLocation", locationOptions)}
    ${select("relations", "projects.memoryMapLinkFilter", relationOptions)}
    <button class="wb-button" data-atlas-action="reset" type="button">${m("projects.memoryAtlasClear")}</button>
  </section>
  <div class="memory-atlas-scene" data-atlas-scene tabindex="0" role="group"
    ${messageAttributes("aria-label", "projects.memoryAtlas", {}, t)} aria-describedby="memory-atlas-help">
    <canvas class="memory-atlas-lines" aria-hidden="true"></canvas>
    <div class="memory-atlas-world" data-atlas-world></div>
    <div class="memory-atlas-status" role="status" aria-live="polite" data-atlas-status></div>
    <div class="memory-atlas-empty" data-atlas-empty hidden>
      <p>${m("projects.memoryAtlasNoMatches")}</p>
      <button class="wb-button" data-atlas-action="reset" type="button">${m("projects.memoryAtlasClear")}</button>
    </div>
    <div class="memory-atlas-zoom" role="group" ${messageAttributes("aria-label", "projects.memoryAtlasZoom", {}, t)}>
      ${button("out", "minus", "projects.memoryAtlasZoomOut")}
      <output data-atlas-scale aria-hidden="true"></output>
      ${button("in", "plus", "projects.memoryAtlasZoomIn")}
      ${button("fit", "expand", "projects.memoryAtlasFit")}
    </div>
  </div>
  <div class="memory-atlas-footer">
    <p id="memory-atlas-help">${m("projects.memoryAtlasHelp")}</p>
    <div class="memory-atlas-legend"><span>${m("projects.memoryMapContentLink")}</span><span>${m("projects.memoryRelationSameSource")}</span></div>
  </div>`,
  );

  const scene = requireElement("[data-atlas-scene]", host);
  const world = requireElement("[data-atlas-world]", host);
  const form = requireElement("form", host);
  const filters = {
    kind: requireElement("select[data-atlas-kind]", host),
    topic: requireElement("select[data-atlas-topic]", host),
    period: requireElement("select[data-atlas-period]", host),
    location: requireElement("select[data-atlas-location]", host),
    relations: requireElement("select[data-atlas-relations]", host),
  };
  return {
    scene,
    world,
    form,
    canvas: requireElement("canvas", scene),
    scale: requireElement("output[data-atlas-scale]", scene),
    query: requireElement("input", form),
    group: requireElement("select[data-atlas-group]", host),
    filters,
    filtersPanel: requireElement("[data-atlas-filters-panel]", host),
    filtersButton: requireElement('button[data-atlas-action="filters"]', host),
    focusButton: requireElement('button[data-atlas-action="focus"]', host),
    empty: requireElement("[data-atlas-empty]", scene),
    status: requireElement("[data-atlas-status]", scene),
    renderGraph(layout: AtlasLayout, group: AtlasGroup) {
      return renderAtlasGraph(world, layout, group, locationNames, m);
    },
  };
}

function renderAtlasGraph(
  world: HTMLElement,
  layout: AtlasLayout,
  group: AtlasGroup,
  locationNames: ReadonlyMap<string, string>,
  m: (key: MessageId) => string,
) {
  const clusterTitle = (key: string) => {
    if (group === "location") {
      const name = locationNames.get(key);
      return name ? escape(name) : m("projects.memoryAtlasUngroupedLocation");
    }
    return group === "kind" && key === "topic" ? m("projects.memoryAtlasTopic") : m(copy[key as keyof typeof copy]);
  };
  setMessageHtml(
    world,
    layout.clusters
      .map(
        ({ x, y, width, height, color, key, count }) =>
          `<div aria-hidden="true" class="memory-atlas-cluster" style="left:${x}px;top:${y}px;width:${width}px;height:${height}px;--atlas-ink:var(--memory-atlas-c${color})">
      <span>${clusterTitle(key)} <small>${count}</small></span></div>`,
      )
      .join("") +
      layout.points
        .map(
          ({ entry, title, x, y, color, priority, label, atlas }) => `<button type="button" tabindex="-1"
      class="memory-atlas-node" data-atlas-node="${escape(entry.id)}" data-memory-place="${escape(entry.id)}" data-priority="${label}" data-episode="${!!entry.episode}"
      title="${escape(title)}" aria-label="${escape(title)}" aria-pressed="false" style="left:${x}px;top:${y}px;--atlas-ink:var(--memory-atlas-c${color});--atlas-dot:${Math.max(21, Math.min(35, 28 + priority / 12))}px">
      <span class="memory-atlas-dot" aria-hidden="true">${codexIcon(icons[atlas.kind] ?? "gitBranch")}</span>
      <span data-i18n-ignore class="memory-atlas-label">${escape(title)}</span></button>`,
        )
        .join(""),
  );
  return new Map(
    [...world.querySelectorAll<HTMLButtonElement>("[data-atlas-node]")].map((marker) => [
      marker.dataset.atlasNode!,
      marker,
    ]),
  );
}

export type AtlasFrame = ReturnType<typeof mountAtlasFrame>;
