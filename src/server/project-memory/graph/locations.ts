import type { MemoryEntry, MemoryTerrainLink } from "../../../shared/project-memory/contracts.js";
import { projectMemoryMatcher } from "../projection.js";

type Location = { id: string; distance: number };
const maxAncestors = 4;

function append(index: Map<string, Set<string>>, from: string, to: string) {
  const links = index.get(from);
  if (links) links.add(to);
  else index.set(from, new Set([to]));
}

/** Geographic paths follow authored containment outwards from a place tied to a record. */
export function memoryLocationPaths(entries: readonly MemoryEntry[], links: readonly MemoryTerrainLink[]) {
  const places = new Set(entries.filter(({ entity }) => entity === "place").map(({ id }) => id));
  const parents = new Map<string, Set<string>>();
  const direct = new Map<string, Set<string>>();
  for (const id of places) append(direct, id, id);
  for (const { from, to, kind, source } of links) {
    if (!source || !places.has(to)) continue;
    if (kind === "locatedIn" && places.has(from)) append(parents, from, to);
    if ((kind === "about" || kind === "destination" || kind === "tookPlaceAt") && !places.has(from))
      append(direct, from, to);
  }

  const result = new Map<string, { locations: Location[]; group?: string }>();
  for (const [id, anchors] of direct) {
    const distances = new Map([...anchors].map((place) => [place, 0]));
    let frontier = [...anchors];
    for (let distance = 1; distance <= maxAncestors && frontier.length; distance++) {
      const next: string[] = [];
      for (const current of frontier) {
        for (const parent of parents.get(current) ?? []) {
          if (distances.has(parent)) continue;
          distances.set(parent, distance);
          next.push(parent);
        }
      }
      frontier = next;
    }
    const roots = [...distances.keys()].filter((place) => !parents.get(place)?.size);
    result.set(id, {
      locations: [...distances].map(([id, distance]) => ({ id, distance })),
      ...(roots.length === 1 ? { group: roots[0] } : {}),
    });
  }
  return result;
}

export function geographicMemoryRanks(
  entries: readonly MemoryEntry[],
  links: readonly MemoryTerrainLink[],
  labels: ReadonlyMap<string, ReadonlySet<string>>,
  query: string,
) {
  const matches = projectMemoryMatcher(query);
  const ranks = new Map<string, number>();
  if (!matches) return ranks;

  const paths = memoryLocationPaths(entries, links);
  const matched = new Map<string, number>();
  for (const entry of entries) {
    if (entry.entity !== "place") continue;
    for (const label of labels.get(entry.id) ?? []) {
      const name = label
        .normalize("NFKC")
        .toLowerCase()
        .replace(/[^\p{L}\p{N}]+/gu, "-")
        .replace(/^-+|-+$/gu, "");
      if (Array.from(name).length >= 2 && matches(name)) {
        matched.set(entry.id, 0.82);
        break;
      }
      // Allow an abbreviated road name before a question about a nearby shop.
      const stem = /^(\p{Script=Han}{2,8})(?:大道|公路|路|街|巷)$/u.exec(name)?.[1];
      if (stem && visibleRoadQuestion(query, stem)) matched.set(entry.id, 0.72);
    }
  }
  if (!matched.size) return ranks;

  for (const { id, entity } of entries) {
    if (entity) continue;
    const locations = paths.get(id)?.locations ?? [];
    const rank = locations.reduce(
      (best, place) => Math.max(best, (matched.get(place.id) ?? 0) - place.distance * 0.09),
      0,
    );
    if (rank > 0) ranks.set(id, rank);
  }
  return ranks;
}

function visibleRoadQuestion(query: string, stem: string) {
  const normalized = query.normalize("NFKC");
  const index = normalized.lastIndexOf(stem);
  if (index < 0) return false;
  const following = normalized.slice(index + stem.length);
  return /^(?:那[邊边]|附近|一[帶带]|的)?[、，,\s]*(?:哪[一间間家]?|[甚什][么麼麽]|有[没沒]有|有沒有)/u.test(following);
}
