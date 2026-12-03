import { closestElement, findElement } from "../core/dom.js";
import type { mountAtlasCamera } from "./memory-atlas-camera.js";
import type { AtlasFrame } from "./memory-atlas-markup.js";
import { atlasGroups, defaultAtlasFilters, type AtlasPoint, type MemoryAtlasState } from "./memory-atlas-model.js";

const filterFields = ["kind", "topic", "period", "location"] as const;
const directions = {
  ArrowLeft: { axis: "x", sign: -1 },
  ArrowRight: { axis: "x", sign: 1 },
  ArrowUp: { axis: "y", sign: -1 },
  ArrowDown: { axis: "y", sign: 1 },
} as const;
type AtlasDirection = keyof typeof directions;

export function nearestAtlasPoint<T extends { x: number; y: number }>(
  points: readonly T[],
  current: T,
  key: AtlasDirection,
) {
  const { axis, sign } = directions[key];
  const cross = axis === "x" ? "y" : "x";
  let best: T | undefined;
  let bestDistance = Infinity;
  for (const point of points) {
    const main = sign * (point[axis] - current[axis]);
    if (main <= 0) continue;
    const distance = main + Math.abs(point[cross] - current[cross]) * 2;
    if (distance < bestDistance) {
      best = point;
      bestDistance = distance;
    }
  }
  return best;
}

interface AtlasInputOptions {
  host: HTMLElement;
  frame: AtlasFrame;
  state: MemoryAtlasState;
  camera: Pick<ReturnType<typeof mountAtlasCamera>, "center" | "fit" | "reveal" | "zoom">;
  compact: MediaQueryList;
  render: (animate?: boolean) => void;
  onSelect: (id: string, touch?: boolean) => void;
  current: () => {
    points: readonly AtlasPoint[];
    pointById: ReadonlyMap<string, AtlasPoint>;
    markers: ReadonlyMap<string, HTMLButtonElement>;
    selected: string;
  };
}

/** Input is scoped to one mount and reads the current graph after each render. */
export function bindAtlasInput({ host, frame, state, camera, compact, render, onSelect, current }: AtlasInputOptions) {
  const events = new AbortController();
  const { signal } = events;
  const { scene, form, query, group, filters, filtersPanel, filtersButton } = frame;
  let inputFrame = 0;

  function syncFilters() {
    cancelAnimationFrame(inputFrame);
    inputFrame = 0;
    query.value = state.filters.query;
    for (const field of filterFields) filters[field].value = state.filters[field];
    filters.relations.value = state.filters.relations;
  }

  function reset() {
    state.filters = { ...defaultAtlasFilters };
    syncFilters();
    const focus = filtersPanel.hidden ? query : findElement('button[data-atlas-action="reset"]', filtersPanel);
    render();
    (focus ?? query).focus({ preventScroll: true });
  }

  function click(event: MouseEvent) {
    const button = closestElement("button", event.target);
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
      case "filters":
        filtersPanel.hidden = !filtersPanel.hidden;
        filtersButton.setAttribute("aria-expanded", String(!filtersPanel.hidden));
        if (!filtersPanel.hidden && event.detail === 0) filters.kind.focus();
        break;
      case "reset":
        reset();
        break;
    }
  }

  function change({ target }: Event) {
    if (target === group) {
      const grouping = atlasGroups.find((key) => key === group.value);
      if (grouping) state.group = grouping;
    } else if (target === filters.relations) {
      const value = filters.relations.value;
      if (value === "all" || value === "semantic" || value === "source") state.filters.relations = value;
    } else {
      const field = filterFields.find((name) => target === filters[name]);
      if (!field) return;
      state.filters[field] = filters[field].value;
    }
    render();
  }

  function keydown(event: KeyboardEvent) {
    const { key } = event;
    if (key === "+" || key === "-" || key === "Home") {
      event.preventDefault();
      if (key === "Home") camera.fit();
      else camera.zoom(key === "+" ? 1.3 : 1 / 1.3);
      return;
    }
    if (!Object.hasOwn(directions, key)) return;
    const { points, pointById, markers, selected } = current();
    const focused = closestElement("button[data-atlas-node]", event.target)?.dataset.atlasNode ?? "";
    const point = pointById.get(focused) ?? pointById.get(selected);
    event.preventDefault();
    const next = point ? nearestAtlasPoint(points, point, key as AtlasDirection) : points[0];
    if (next) markers.get(next.entry.id)?.focus({ preventScroll: true });
  }

  filtersButton.setAttribute("aria-expanded", "false");
  host.addEventListener("click", click, { signal });
  host.addEventListener("change", change, { signal });
  query.addEventListener(
    "input",
    () => {
      cancelAnimationFrame(inputFrame);
      inputFrame = requestAnimationFrame(() => {
        inputFrame = 0;
        state.filters.query = query.value;
        render(false);
      });
    },
    { signal },
  );
  form.addEventListener(
    "submit",
    (event) => {
      event.preventDefault();
      const { pointById, points, selected } = current();
      const node =
        pointById.get(selected) ??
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
    ({ target }) => {
      const id = closestElement("button[data-atlas-node]", target)?.dataset.atlasNode;
      const node = id ? current().pointById.get(id) : undefined;
      if (node) camera.reveal(node);
    },
    { signal },
  );
  scene.addEventListener("keydown", keydown, { signal });
  compact.addEventListener("change", () => render(false), { signal });

  return {
    syncFilters,
    close() {
      events.abort();
      cancelAnimationFrame(inputFrame);
    },
  };
}
