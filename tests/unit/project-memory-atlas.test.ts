import { expect, test } from "bun:test";
import { nearestAtlasPoint } from "../../src/client/projects/memory-atlas-input.js";
import {
  arrangeAtlas,
  atlasNodes,
  defaultAtlasFilters,
  filterAtlas,
} from "../../src/client/projects/memory-atlas-model.js";
import { projectMemoryAtlas } from "../../src/server/project-memory/atlas-projection.js";
import type { MemoryEntry } from "../../src/shared/project-memory/contracts.js";

const now = Date.UTC(2026, 10, 29);
const day = 86400000;
const entry = (id: string, title: string, recordedAt?: number): MemoryEntry => ({
  id,
  key: title.replaceAll(" ", "-").toLowerCase(),
  title,
  scope: "project",
  state: "active",
  value: title,
  version: id,
  sources: [],
  ...(recordedAt === undefined ? {} : { recordedAt }),
});

test("atlas keyboard movement respects direction, sideways distance and stable ties", () => {
  const current = { x: 0, y: 0 };
  const wide = { x: 8, y: 8 };
  const aligned = { x: 12, y: 0 };
  const tied = { x: 10, y: 1 };
  const left = { x: -2, y: 0 };
  const above = { x: 0, y: -3 };
  const points = [current, wide, aligned, tied, left, above];
  expect(nearestAtlasPoint(points, current, "ArrowRight")).toBe(aligned);
  expect(nearestAtlasPoint(points, current, "ArrowLeft")).toBe(left);
  expect(nearestAtlasPoint(points, current, "ArrowUp")).toBe(above);
  expect(nearestAtlasPoint([current, left, above], current, "ArrowDown")).toBeUndefined();
});

test("atlas keeps a dense project together and retains source relationships with linear edge counts", () => {
  const sources = [{ conversationId: "test", messageId: "shared" }];
  const rows = Array.from({ length: 155 }, (_, index) => ({
    ...entry(String(index), index % 2 ? "Food preference " + index : "Travel route " + index, now - index * day),
    sources,
  }));
  rows[1]!.event = { status: "planned", date: "2026-12-12" };
  const graph = projectMemoryAtlas(rows, new Map(), [
    {
      from: "0",
      to: "1",
      kind: "destination",
      source: sources[0],
      quote: "Original detail.",
    },
  ]);
  expect(graph.plates).toHaveLength(1);
  expect(graph.places).toHaveLength(155);
  expect(graph.links).toHaveLength(154);
  expect(graph.links[0]?.quote).toBe("Original detail.");
  const nodes = atlasNodes(graph, now);
  expect(nodes[1]?.period).toBe("future");
  expect(nodes[2]?.atlas.topics).toContain("travel");
  const narrowed = filterAtlas(nodes, graph.links, { ...defaultAtlasFilters, topic: "food", period: "month" }, "0");
  expect(narrowed.nodes.every((node) => node.topic === "food" && ["week", "month"].includes(node.period))).toBe(true);
  for (const compact of [false, true]) {
    for (const mode of ["topic", "kind", "time", "location", "none"] as const) {
      const layout = arrangeAtlas(nodes, mode, compact);
      expect(layout.points).toHaveLength(155);
      expect(new Set(layout.points.map(({ x, y }) => x + ":" + y)).size).toBe(155);
      expect(layout.points.every(({ x, y }) => x > 0 && x < layout.width && y > 0 && y < layout.height)).toBe(true);
    }
  }
});

test("the focused atlas admits two hops with the selected relation filter", () => {
  const nodes = atlasNodes(
    projectMemoryAtlas(
      ["a", "b", "c", "d"].map((id) => entry(id, id, now)),
      new Map(),
      [],
    ),
    now,
  );
  const links = [
    { from: "a", to: "b", kind: "parentOf" },
    { from: "b", to: "c", kind: "participant" },
    { from: "c", to: "d", kind: "sameSource" },
  ] as const;
  const found = filterAtlas(nodes, [...links], { ...defaultAtlasFilters, focus: true, relations: "semantic" }, "a");
  expect(found.nodes.map(({ entry }) => entry.id)).toEqual(["a", "b", "c"]);
  expect(found.links.map(({ kind }) => kind)).toEqual(["parentOf", "participant"]);
});
