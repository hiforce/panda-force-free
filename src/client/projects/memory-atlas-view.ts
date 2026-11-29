import { memoryAtlasTopics } from "../../shared/project-memory/atlas.js";
import type { MemoryTerrain } from "../../shared/project-memory/contracts.js";
import { escapeHtml as escape } from "../../shared/html.js";
import type { Translate } from "../../shared/i18n/messages.js";
import { codexIcon } from "../codex-icons.js";
import { messageAttributes, messageHtml, setMessageHtml } from "../i18n.js";
import { mountAtlasCamera } from "./memory-atlas-camera.js";
import {
  arrangeAtlas,
  atlasGroups,
  atlasNodes,
  atlasPeriods,
  defaultAtlasFilters,
  filterAtlas,
  type AtlasFilters,
  type AtlasGroup,
  type AtlasKind,
  type AtlasPoint,
} from "./memory-atlas-model.js";
import { atlasPositionedEdges, paintAtlas } from "./memory-atlas-paint.js";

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

export type MemoryAtlasState = { group: AtlasGroup; filters: AtlasFilters };
export const initialAtlasState = (): MemoryAtlasState => ({ group: "topic", filters: { ...defaultAtlasFilters } });

export function mountMemoryAtlasView(
  host: HTMLElement,
  t: Translate,
  data: MemoryTerrain,
  state: MemoryAtlasState,
  onSelect: (id: string, touch?: boolean) => void,
  layoutControl: string,
) {
  const events = new AbortController();
  const { signal } = events;
  const nodes = atlasNodes(data);
  const m = (key: Parameters<typeof messageHtml>[0]) => messageHtml(key, {}, t);
  const option = (key: string, label: Parameters<typeof messageHtml>[0], value: string) =>
    `<option data-pf-message="${label}" value="${key}"${value === key ? " selected" : ""}>${escape(t(label))}</option>`;
  const select = (field: string, label: Parameters<typeof messageHtml>[0], options: string, hidden = false) =>
    `<label class="wb-field"><span${hidden ? ' class="sr-only"' : ""}>${m(label)}</span><select class="wb-select" data-atlas-${field}>${options}</select></label>`;
  const button = (action: string, glyph: string, title: Parameters<typeof messageHtml>[0], text = false) =>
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

  const get = <T extends HTMLElement>(selector: string) => host.querySelector<T>(selector)!;
  const scene = get("[data-atlas-scene]");
  const canvas = get<HTMLCanvasElement>("canvas");
  const world = get("[data-atlas-world]");
  const zoom = get<HTMLOutputElement>("[data-atlas-scale]");
  const percentage = new Intl.NumberFormat(document.documentElement.lang || undefined, {
    style: "percent",
    maximumFractionDigits: 0,
  });
  const query = get<HTMLInputElement>("input[type=search]");
  const compact = matchMedia("(max-width: 760px)");
  const motion = matchMedia("(prefers-reduced-motion: reduce)");
  let selected = "";
  let points: AtlasPoint[] = [];
  let pointById = new Map<string, AtlasPoint>();
  let markers = new Map<string, HTMLButtonElement>();
  let edges: ReturnType<typeof atlasPositionedEdges> = [];
  let last: Parameters<typeof paintAtlas>[1] | undefined;
  let screenWidth = 1,
    screenHeight = 1,
    pulse = 0,
    pulseFrame = 0,
    inputFrame = 0;
  let palette: string[] = [];
  function colors() {
    const style = getComputedStyle(scene);
    palette = Array.from({ length: 11 }, (_, index) => style.getPropertyValue(`--memory-atlas-c${index}`).trim());
  }
  colors();
  const theme = new MutationObserver(() => {
    colors();
    draw();
  });
  theme.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme", "data-appearance"] });
  function draw() {
    if (last) paintAtlas(canvas, last, screenWidth, screenHeight, edges, palette, selected, pulse);
  }
  const camera = mountAtlasCamera(scene, motion, (next, width, height) => {
    last = next;
    screenWidth = width;
    screenHeight = height;
    world.style.setProperty("--atlas-label-scale", String(Math.min(3.45, Math.max(1, 0.78 / next.scale))));
    world.style.transform = `translate(${next.x}px,${next.y}px) scale(${next.scale})`;
    zoom.value = percentage.format(next.scale);
    scene.dataset.labels = next.scale >= 0.78 ? "full" : next.scale >= 0.45 ? "primary" : "few";
    draw();
  });

  function selection(animate = false) {
    const adjacent = new Set<string>();
    for (const { from, to } of edges) {
      if (from.entry.id === selected) adjacent.add(to.entry.id);
      if (to.entry.id === selected) adjacent.add(from.entry.id);
    }
    const active = markers.has(selected) ? selected : points[0]?.entry.id;
    for (const [id, marker] of markers) {
      marker.tabIndex = id === active ? 0 : -1;
      marker.setAttribute("aria-pressed", String(id === selected));
      marker.dataset.neighbor = String(adjacent.has(id));
    }
    scene.dataset.selected = String(markers.has(selected));
    const focus = get<HTMLButtonElement>('[data-atlas-action="focus"]');
    focus.disabled = !selected;
    focus.setAttribute("aria-pressed", String(state.filters.focus));
    cancelAnimationFrame(pulseFrame);
    pulse = 0;
    draw();
    if (!animate || motion.matches || !adjacent.size) return;
    const start = performance.now();
    const tick = (time: number) => {
      pulse = (time - start) / 850;
      draw();
      if (pulse < 1) pulseFrame = requestAnimationFrame(tick);
    };
    pulseFrame = requestAnimationFrame(tick);
  }

  function render(animate = true) {
    const visible = filterAtlas(nodes, data.links, state.filters, selected);
    const layout = arrangeAtlas(visible.nodes, state.group, compact.matches);
    points = layout.points;
    pointById = new Map(points.map((node) => [node.entry.id, node]));
    edges = atlasPositionedEdges(points, visible.links);
    if (selected && !pointById.has(selected)) {
      selected = "";
      state.filters.focus = false;
      onSelect("");
    }
    get("[data-atlas-empty]").hidden = points.length !== 0;
    setMessageHtml(
      get("[data-atlas-status]"),
      messageHtml("projects.memoryAtlasCounts", { nodes: points.length, links: edges.length }, t),
    );
    const filtersOn = [
      state.filters.kind,
      state.filters.topic,
      state.filters.period,
      state.filters.location,
      state.filters.relations !== "all",
    ].filter(Boolean).length;
    const filterButton = get('[data-atlas-action="filters"]');
    filterButton.dataset.active = String(filtersOn > 0);
    const clusterTitle = (key: string) => {
      if (state.group === "location") {
        const name = locationNames.get(key);
        return name ? escape(name) : m("projects.memoryAtlasUngroupedLocation");
      }
      return state.group === "kind" && key === "topic"
        ? m("projects.memoryAtlasTopic")
        : m(copy[key as keyof typeof copy]);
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
        points
          .map(
            ({ entry, title, x, y, color, priority, label, atlas }) => `<button type="button" tabindex="-1"
        class="memory-atlas-node" data-atlas-node="${entry.id}" data-memory-place="${entry.id}" data-priority="${label}" data-episode="${!!entry.episode}"
        title="${escape(title)}" aria-label="${escape(title)}" aria-pressed="false" style="left:${x}px;top:${y}px;--atlas-ink:var(--memory-atlas-c${color});--atlas-dot:${Math.max(21, Math.min(35, 28 + priority / 12))}px">
        <span class="memory-atlas-dot" aria-hidden="true">${codexIcon(icons[atlas.kind] ?? "gitBranch")}</span>
        <span data-i18n-ignore class="memory-atlas-label">${escape(title)}</span></button>`,
          )
          .join(""),
    );
    markers = new Map(
      [...world.querySelectorAll<HTMLButtonElement>("[data-atlas-node]")].map((marker) => [
        marker.dataset.atlasNode!,
        marker,
      ]),
    );
    camera.layout(layout, animate);
    selection();
  }

  function reset() {
    state.filters = { ...defaultAtlasFilters };
    query.value = "";
    for (const field of ["kind", "topic", "period", "location", "relations"] as const)
      get<HTMLSelectElement>(`[data-atlas-${field}]`).value = state.filters[field];
    const focus = host.querySelector<HTMLElement>(
      '[data-atlas-filters-panel]:not([hidden]) [data-atlas-action="reset"]',
    );
    render();
    (focus ?? query).focus({ preventScroll: true });
  }
  host.addEventListener(
    "click",
    (event) => {
      const button = (event.target as Element).closest<HTMLButtonElement>("button");
      if (!button || !host.contains(button)) return;
      const id = button.dataset.atlasNode;
      if (id) {
        event.stopPropagation();
        onSelect(id, event.detail > 0);
        return;
      }
      switch (button.dataset.atlasAction) {
        case "focus":
          state.filters.focus = !state.filters.focus;
          render();
          break;
        case "in":
          camera.zoom(1.3);
          break;
        case "out":
          camera.zoom(1 / 1.3);
          break;
        case "fit":
          camera.fit();
          break;
        case "filters": {
          const panel = get("[data-atlas-filters-panel]");
          panel.hidden = !panel.hidden;
          button.setAttribute("aria-expanded", String(!panel.hidden));
          if (!panel.hidden && event.detail === 0) get<HTMLSelectElement>("[data-atlas-kind]").focus();
          break;
        }
        case "reset":
          reset();
          break;
      }
    },
    { signal },
  );
  get('[data-atlas-action="filters"]').setAttribute("aria-expanded", "false");
  host.addEventListener(
    "change",
    (event) => {
      const control = event.target;
      if (!(control instanceof HTMLSelectElement) || control.matches("[data-memory-layout]")) return;
      const grouping = atlasGroups.find((key) => key === control.value);
      if (control.matches("[data-atlas-group]") && grouping) state.group = grouping;
      else if (control.matches("[data-atlas-relations]")) {
        if (control.value === "all" || control.value === "semantic" || control.value === "source")
          state.filters.relations = control.value;
      } else {
        for (const field of ["kind", "topic", "period", "location"] as const)
          if (control.matches(`[data-atlas-${field}]`)) state.filters[field] = control.value;
      }
      render();
    },
    { signal },
  );
  query.addEventListener(
    "input",
    () => {
      cancelAnimationFrame(inputFrame);
      inputFrame = requestAnimationFrame(() => {
        state.filters.query = query.value;
        render(false);
      });
    },
    { signal },
  );
  get("form").addEventListener(
    "submit",
    (event) => {
      event.preventDefault();
      const node =
        points.find(({ entry }) => entry.id === selected) ??
        points.reduce<AtlasPoint | undefined>(
          (best, item) => (!best || item.priority > best.priority ? item : best),
          undefined,
        );
      if (!node) return;
      onSelect(node.entry.id);
      camera.center(node, true);
    },
    { signal },
  );
  scene.addEventListener(
    "focusin",
    (event) => {
      const id = (event.target as HTMLElement).dataset.atlasNode;
      const node = id ? pointById.get(id) : undefined;
      if (node) camera.reveal(node);
    },
    { signal },
  );
  scene.addEventListener(
    "keydown",
    (event) => {
      const key = event.key;
      if (key === "+" || key === "-" || key === "Home") {
        event.preventDefault();
        if (key === "Home") camera.fit();
        else camera.zoom(key === "+" ? 1.3 : 1 / 1.3);
        return;
      }
      if (!["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(key)) return;
      const current = pointById.get((event.target as HTMLElement).dataset.atlasNode ?? "") ?? pointById.get(selected);
      event.preventDefault();
      const horizontal = key === "ArrowLeft" || key === "ArrowRight";
      const direction = key === "ArrowLeft" || key === "ArrowUp" ? -1 : 1;
      const next = current
        ? points
            .map((node) => {
              const x = node.x - current.x,
                y = node.y - current.y;
              const main = direction * (horizontal ? x : y);
              return { node, distance: main > 0 ? main + Math.abs(horizontal ? y : x) * 2 : Infinity };
            })
            .sort((a, b) => a.distance - b.distance)
            .find(({ distance }) => Number.isFinite(distance))?.node
        : points[0];
      if (next) markers.get(next.entry.id)?.focus({ preventScroll: true });
    },
    { signal },
  );
  compact.addEventListener("change", () => render(false), { signal });
  render(false);
  return {
    select(id: string, animate = false) {
      if (selected === id) return;
      selected = id;
      if (!id && state.filters.focus) {
        state.filters.focus = false;
        render(false);
      } else if (state.filters.focus) render(false);
      selection(animate);
    },
    locate(id: string) {
      if (!pointById.has(id) && nodes.some(({ entry }) => entry.id === id)) {
        state.filters = { ...defaultAtlasFilters, relations: state.filters.relations };
        query.value = "";
        for (const field of ["kind", "topic", "period", "location"] as const)
          get<HTMLSelectElement>(`[data-atlas-${field}]`).value = "";
        render(false);
      }
      const node = pointById.get(id);
      if (node) camera.center(node, true);
    },
    close() {
      events.abort();
      theme.disconnect();
      camera.close();
      cancelAnimationFrame(pulseFrame);
      cancelAnimationFrame(inputFrame);
    },
  };
}
