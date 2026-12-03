import type { MemoryTerrain } from "../../shared/project-memory/contracts.js";
import type { Translate } from "../../shared/i18n/messages.js";
import { messageHtml, setMessageHtml } from "../i18n/index.js";
import { mountAtlasCamera } from "./memory-atlas-camera.js";
import { bindAtlasInput } from "./memory-atlas-input.js";
import { mountAtlasFrame } from "./memory-atlas-markup.js";
import {
  arrangeAtlas,
  atlasNodes,
  defaultAtlasFilters,
  filterAtlas,
  type AtlasPoint,
  type MemoryAtlasState,
} from "./memory-atlas-model.js";
import { atlasPositionedEdges, paintAtlas } from "./memory-atlas-paint.js";

export function mountMemoryAtlasView(
  host: HTMLElement,
  t: Translate,
  data: MemoryTerrain,
  state: MemoryAtlasState,
  onSelect: (id: string, touch?: boolean) => void,
  layoutControl: string,
) {
  const nodes = atlasNodes(data);
  const frame = mountAtlasFrame(host, t, nodes, state, layoutControl);
  const { scene, canvas, world, scale: zoom } = frame;
  const percentage = new Intl.NumberFormat(document.documentElement.lang || undefined, {
    style: "percent",
    maximumFractionDigits: 0,
  });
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
    pulseFrame = 0;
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
    frame.focusButton.disabled = !selected;
    frame.focusButton.setAttribute("aria-pressed", String(state.filters.focus));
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
    frame.empty.hidden = points.length !== 0;
    setMessageHtml(
      frame.status,
      messageHtml("projects.memoryAtlasCounts", { nodes: points.length, links: edges.length }, t),
    );
    const filtersOn = [
      state.filters.kind,
      state.filters.topic,
      state.filters.period,
      state.filters.location,
      state.filters.relations !== "all",
    ].filter(Boolean).length;
    frame.filtersButton.dataset.active = String(filtersOn > 0);
    markers = frame.renderGraph(layout, state.group);
    camera.layout(layout, animate);
    selection();
  }

  const input = bindAtlasInput({
    host,
    frame,
    state,
    camera,
    compact,
    render,
    onSelect,
    current: () => ({ points, pointById, markers, selected }),
  });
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
        input.syncFilters();
        render(false);
      }
      const node = pointById.get(id);
      if (node) camera.center(node, true);
    },
    close() {
      input.close();
      theme.disconnect();
      camera.close();
      cancelAnimationFrame(pulseFrame);
    },
  };
}
