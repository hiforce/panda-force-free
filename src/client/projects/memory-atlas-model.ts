import { memoryAtlasTopics, type MemoryAtlasTopic } from "../../shared/project-memory/atlas.js";
import type { MemoryTerrain, MemoryTerrainPlace } from "../../shared/project-memory/contracts.js";
import { memoryDisplayName } from "../../shared/project-memory/language.js";

export const atlasGroups = ["topic", "kind", "time", "location", "none"] as const;
export type AtlasGroup = (typeof atlasGroups)[number];
export const atlasPeriods = ["older", "quarter", "month", "week", "future", "unknown"] as const;
export type AtlasPeriod = (typeof atlasPeriods)[number];
const day = 86_400_000;

export interface AtlasFilters {
  query: string;
  kind: string;
  topic: string;
  period: string;
  location: string;
  relations: "all" | "semantic" | "source";
  focus: boolean;
}

export const defaultAtlasFilters: AtlasFilters = {
  query: "",
  kind: "",
  topic: "",
  period: "",
  location: "",
  relations: "all",
  focus: false,
};

export type MemoryAtlasState = { group: AtlasGroup; filters: AtlasFilters };
export const initialAtlasState = (): MemoryAtlasState => ({ group: "topic", filters: { ...defaultAtlasFilters } });

export type AtlasPlace = MemoryTerrainPlace & { atlas: NonNullable<MemoryTerrainPlace["atlas"]> };
export type AtlasKind = AtlasPlace["atlas"]["kind"];
export type AtlasNode = AtlasPlace & {
  title: string;
  period: AtlasPeriod;
  topic: MemoryAtlasTopic;
  priority: number;
  locationNames: string[];
};
export type AtlasPoint = AtlasNode & { x: number; y: number; color: number; label: boolean };
export type AtlasCluster = {
  key: string;
  x: number;
  y: number;
  width: number;
  height: number;
  color: number;
  count: number;
};
export type AtlasLayout = { points: AtlasPoint[]; clusters: AtlasCluster[]; width: number; height: number };

export function atlasNodes(data: MemoryTerrain, now = Date.now()): AtlasNode[] {
  const places = new Map(
    data.places.filter(({ entry }) => entry.entity === "place").map(({ entry }) => [entry.id, entry.title ?? ""]),
  );
  return data.places.flatMap((place) => {
    if (!place.atlas) return [];
    const age = place.time ? (now - place.time.at) / day : Infinity;
    const period = !place.time
      ? "unknown"
      : age < 0
        ? "future"
        : age < 7
          ? "week"
          : age < 30
            ? "month"
            : age < 90
              ? "quarter"
              : "older";
    return [
      {
        ...place,
        atlas: place.atlas,
        title: place.entry.title ?? memoryDisplayName(place.entry.key),
        period,
        topic: place.atlas.topics[0] ?? "other",
        locationNames: (place.atlas.locations ?? []).map((id) => places.get(id) ?? "").filter(Boolean),
        priority: (place.entry.annotations?.importance ?? 45) + (place.entry.episode ? -30 : 0),
      },
    ];
  });
}

const normalize = (value: string) => value.normalize("NFKC").toLowerCase().trim();

export function containsAtlasQuery(node: AtlasNode, query: string) {
  if (!query.trim()) return true;
  const words = normalize(query).split(/\s+/u).filter(Boolean);
  const text = normalize(
    [
      node.title,
      node.entry.value,
      ...node.locationNames,
      ...(node.entry.annotations?.keywords ?? []),
      ...(node.entry.annotations?.aliases ?? []),
    ].join(" "),
  );
  return words.every((word) => text.includes(word));
}

function atlasPeriodMatches(period: AtlasPeriod, range: string) {
  if (!range) return true;
  if (range === "month") return period === "week" || period === "month";
  if (range === "quarter") return period === "week" || period === "month" || period === "quarter";
  return period === range;
}

export function filterAtlas(
  nodes: AtlasNode[],
  links: MemoryTerrain["links"],
  filters: AtlasFilters,
  selected: string,
) {
  const edges = links.filter(
    ({ kind }) =>
      filters.relations === "all" ||
      (filters.relations === "source"
        ? kind === "sameSource" || kind === "sameTopic"
        : kind !== "sameSource" && kind !== "sameTopic"),
  );
  const eligible = nodes.filter(
    (node) =>
      (!filters.kind || node.atlas.kind === filters.kind) &&
      (!filters.topic || node.atlas.topics.includes(filters.topic as MemoryAtlasTopic)) &&
      atlasPeriodMatches(node.period, filters.period) &&
      (!filters.location || !!node.atlas.locations?.includes(filters.location)) &&
      containsAtlasQuery(node, filters.query),
  );
  const visible = new Set(eligible.map(({ entry }) => entry.id));
  const candidates = edges.filter(({ from, to }) => visible.has(from) && visible.has(to));
  if (!filters.focus || !visible.has(selected)) return { nodes: eligible, links: candidates };
  const range = new Set([selected]);
  // Snapshot each frontier so a pass advances exactly one relationship.
  for (let hop = 0; hop < 2; hop++) {
    const frontier = new Set(range);
    for (const { from, to } of candidates) {
      if (frontier.has(from)) range.add(to);
      if (frontier.has(to)) range.add(from);
    }
  }
  return {
    nodes: eligible.filter(({ entry }) => range.has(entry.id)),
    links: candidates.filter(({ from, to }) => range.has(from) && range.has(to)),
  };
}

function groupOf(node: AtlasNode, mode: AtlasGroup) {
  if (mode === "time") return node.period;
  if (mode === "kind") return node.atlas.kind;
  if (mode === "location") return node.atlas.locationGroup ?? "ungrouped";
  return mode === "topic" ? node.topic : "none";
}

export function atlasColor(key: string) {
  const natural = [...memoryAtlasTopics, ...atlasPeriods].indexOf(key as MemoryAtlasTopic | AtlasPeriod);
  if (natural >= 0) return natural % 10;
  if (key === "none") return 0;
  let hash = 0;
  for (const character of key) hash = (Math.imul(31, hash) + character.charCodeAt(0)) | 0;
  return (hash >>> 0) % 10;
}

export function arrangeAtlas(nodes: AtlasNode[], mode: AtlasGroup, compact: boolean): AtlasLayout {
  const grouped = new Map<string, AtlasNode[]>();
  for (const node of nodes) {
    const key = groupOf(node, mode);
    const group = grouped.get(key);
    if (group) group.push(node);
    else grouped.set(key, [node]);
  }
  const ordered = [...grouped].sort(([left, a], [right, b]) =>
    mode === "time"
      ? atlasPeriods.indexOf(left as AtlasPeriod) - atlasPeriods.indexOf(right as AtlasPeriod)
      : (left === "other" ? 1 : 0) - (right === "other" ? 1 : 0) || b.length - a.length || left.localeCompare(right),
  );
  const columns = Math.max(
    1,
    Math.min(
      ordered.length,
      mode === "time" ? (compact ? 2 : 6) : compact ? 2 : Math.ceil(Math.sqrt(ordered.length * 1.7)),
    ),
  );
  const gap = compact ? 21 : 32;
  const spacing = 52;
  const goldenAngle = Math.PI * (3 - Math.sqrt(5));
  const cell = ordered.map(([key, group]) => {
    const radius = Math.sqrt(group.length - 1) * spacing;
    const width = Math.max(170, 96 + radius * 2);
    const height = Math.max(132, 119 + radius * 1.47);
    const sorted = [...group].sort(
      (a, b) => b.priority - a.priority || a.title.localeCompare(b.title) || a.entry.id.localeCompare(b.entry.id),
    );
    return { key, sorted, width, height };
  });
  const widths = Array.from({ length: columns }, () => 0);
  const heights: number[] = [];
  for (const [index, item] of cell.entries()) {
    const col = index % columns;
    const row = Math.floor(index / columns);
    widths[col] = Math.max(widths[col]!, item.width);
    heights[row] = Math.max(heights[row] ?? 0, item.height);
  }
  const points: AtlasPoint[] = [];
  const clusters: AtlasCluster[] = [];
  for (const [index, item] of cell.entries()) {
    const row = Math.floor(index / columns);
    const col = index % columns;
    const width = widths[col]!;
    const height = heights[row]!;
    const x = widths.slice(0, col).reduce((a, b) => a + b + gap, gap);
    const y = heights.slice(0, row).reduce((a, b) => a + b + gap, gap);
    const color = atlasColor(item.key);
    if (mode !== "none") clusters.push({ key: item.key, x, y, width, height, color, count: item.sorted.length });
    for (const [position, node] of item.sorted.entries()) {
      const angle = position * goldenAngle - Math.PI / 2;
      const radius = Math.sqrt(position) * spacing;
      points.push({
        ...node,
        color: mode === "none" ? atlasColor(node.atlas.kind) : color,
        x: x + width / 2 + Math.cos(angle) * radius,
        y: y + height / 2 + 16 + Math.sin(angle) * radius * 0.73,
        label: position === 0 || (nodes.length <= 45 && position < 3),
      });
    }
  }
  return {
    points,
    clusters,
    width: widths.reduce((a, b) => a + b + gap, gap),
    height: heights.reduce((a, b) => a + b + gap, gap),
  };
}
