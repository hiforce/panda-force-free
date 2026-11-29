import type { MemoryTerrainLink } from "../../../shared/project-memory/contracts.js";
import { projectMemoryMatcher } from "../projection.js";
import type { projectSemanticGraph } from "./projection.js";

type Graph = ReturnType<typeof projectSemanticGraph>;

function matchedEntities(graph: Graph, query: string) {
  const matches = projectMemoryMatcher(query);
  if (!matches) return [];
  const normalized = query.normalize("NFKC").trim().toLowerCase();
  const qualified = graph.entries.filter(
    (entry) =>
      entry.entity &&
      entry.value &&
      entry.value !== entry.title &&
      normalized.includes(entry.value.toLowerCase().normalize("NFKC")),
  );
  if (qualified.length) return qualified.map(({ id }) => id);
  return [...graph.lookup].flatMap(([id, labels]) =>
    [...labels].some((label) => {
      const term = label
        .normalize("NFKC")
        .toLowerCase()
        .replace(/[^\p{L}\p{N}]+/gu, "-")
        .replace(/^-+|-+$/gu, "");
      return [...term].length >= 2 && matches(term);
    })
      ? [id]
      : [],
  );
}

/** Follows only authored relations, leaving name collisions unresolved. */
export function graphMemoryRanks(graph: Graph, query: string, seeds: readonly string[], ambiguous = false) {
  const entities = matchedEntities(graph, query);
  const roots = [...new Set([...seeds, ...(ambiguous || entities.length === 1 ? entities : [])])];
  if (!roots.length) return new Map<string, number>();
  const byNode = new Map<string, MemoryTerrainLink[]>();
  for (const link of graph.links)
    for (const id of [link.from, link.to]) {
      const links = byNode.get(id);
      if (links) links.push(link);
      else byNode.set(id, [link]);
    }
  const ranks = new Map<string, number>();
  const visible = new Set(graph.entries.filter(({ entity }) => !entity).map(({ id }) => id));
  const visited = new Set(roots);
  let frontier = roots.slice(0, 12);
  for (const rank of [0.68, 0.42]) {
    const next: string[] = [];
    for (const id of frontier)
      for (const link of byNode.get(id) ?? []) {
        const neighbor = link.from === id ? link.to : link.from;
        if (visited.has(neighbor)) continue;
        if (next.length >= 32) break;
        visited.add(neighbor);
        next.push(neighbor);
        if (visible.has(neighbor)) ranks.set(neighbor, rank);
      }
    frontier = next;
  }
  return ranks;
}
