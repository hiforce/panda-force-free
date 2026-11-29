import { type MemoryAtlasKind, type MemoryAtlasTopic } from "../../shared/project-memory/atlas.js";
import type { MemoryEntry, MemoryTerrain, MemoryTerrainLink } from "../../shared/project-memory/contracts.js";
import { memoryLocationPaths } from "./graph/locations.js";
import { digest, type MemoryEvidence } from "./records.js";
import { memorySourceIdentity, organizedMemoryLinks } from "./relations.js";

const atlas = digest(["memory-atlas"]);
const vocabulary: ReadonlyArray<readonly [Exclude<MemoryAtlasTopic, "other">, RegExp]> = [
  [
    "people",
    /家人|家[庭族]|親人|亲人|親子|亲子|子女|朋友|人[際际]|同事|伴侶|伴侣|\b(?:family|relationships?|friends?|children|child|daughter|son|colleagues?)\b/iu,
  ],
  ["food", /[飲饮]食|美食|料理|餐[廳厅]|口味|早餐|\b(?:food|dining|cuisine|meals?|cooking|restaurants?|drinks?)\b/iu],
  ["clothing", /穿搭|服[裝装]|衣著|衣服|時裝|时装|\b(?:clothes|clothing|wardrobe|fashion|outfits?)\b/iu],
  ["home", /居住|住[處处址]|家居|住[房宅]|搬家|\b(?:housing|residence|home|neighbou?rhood|relocation)\b/iu],
  [
    "travel",
    /出行|旅行|旅[遊游]路?[線线]?|度假|交通|目的地|\b(?:travel|trips?|vacations?|visit|transport|destination|commute)\b/iu,
  ],
  [
    "work",
    /[職职][業业]|工作|[項项]目|[職职]涯|[專专]案|工程|[決决]策|文[檔档]|文件|\b(?:work|career|profession|jobs?|projects?|architecture|engineering|documents?|decisions?)\b/iu,
  ],
  ["interests", /興趣|兴趣|[愛爱]好|嗜好|[運运]動|运动|\b(?:hobb(?:y|ies)|interests?|sports?|reading|crafts?)\b/iu],
];

function topicsFor(entry: MemoryEntry) {
  const terms = [
    entry.key.replace(/[-_]/gu, " "),
    entry.title,
    ...(entry.annotations?.path ?? []),
    ...(entry.annotations?.keywords ?? []),
  ].join(" ");
  const topics = vocabulary.flatMap(([topic, pattern]) => (pattern.test(terms) ? [topic] : []));
  if (!topics.length) {
    if (entry.entity === "person") topics.push("people");
    if (entry.entity === "project" || entry.entity === "document" || entry.annotations?.kind === "decision")
      topics.push("work");
  }
  return topics;
}

function kindFor({ entity, episode, event, annotations }: MemoryEntry): MemoryAtlasKind {
  return entity ?? (event ? "event" : episode ? "episode" : (annotations?.kind ?? "fact"));
}

/** Retains explicit relations and connects shared provenance without generating cliques. */
export function projectMemoryAtlas(
  entries: MemoryEntry[],
  groups: ReadonlyMap<string, MemoryEvidence[]>,
  semantic: readonly MemoryTerrainLink[],
  place?: string,
): MemoryTerrain {
  const locationPaths = memoryLocationPaths(entries, semantic);
  const active = new Map(entries.map((entry) => [entry.id, entry]));
  const links: MemoryTerrainLink[] = [];
  const connected = new Set<string>();
  const edgeKeys = new Set<string>();
  const pairKey = (from: string, to: string) => (from < to ? from + ":" + to : to + ":" + from);
  const add = (edge: MemoryTerrainLink) => {
    const key = JSON.stringify([edge.from, edge.to, edge.kind]);
    if (edgeKeys.has(key) || !active.has(edge.from) || !active.has(edge.to) || edge.from === edge.to) return;
    edgeKeys.add(key);
    connected.add(pairKey(edge.from, edge.to));
    links.push(edge);
  };
  for (const edge of semantic) add(edge);
  for (const [from, edges] of organizedMemoryLinks(active, groups)) for (const edge of edges) add({ from, ...edge });

  const byId = new Map(
    entries.map((entry) => [
      entry.id,
      {
        topics: new Set<MemoryAtlasTopic>(topicsFor(entry)),
        at: (groups.get(entry.id) ?? []).reduce(
          (latest, row) => Math.max(latest, row.recordedAt),
          entry.recordedAt ?? 0,
        ),
      },
    ]),
  );
  // Use a connected record's date and subject for projected entities with no record of their own.
  for (const { from, to } of links) {
    for (const [entity, record] of [
      [from, to],
      [to, from],
    ] as const) {
      if (!active.get(entity)?.entity || active.get(record)?.entity) continue;
      const node = byId.get(entity)!;
      const neighbor = byId.get(record)!;
      node.at = Math.max(node.at, neighbor.at);
      for (const topic of neighbor.topics) node.topics.add(topic);
    }
  }
  const sourceRoots = new Map<string, string>();
  for (const entry of entries) {
    if (entry.entity) continue;
    for (const source of entry.sources) {
      const identity = memorySourceIdentity(source);
      const root = sourceRoots.get(identity);
      if (!root) sourceRoots.set(identity, entry.id);
      else if (!connected.has(pairKey(root, entry.id))) add({ from: root, to: entry.id, kind: "sameSource", source });
    }
  }
  return {
    topic: null,
    topics: [],
    plate: entries.length ? atlas : null,
    plates: entries.length ? [atlas] : [],
    related: [],
    ...(place && active.has(place) ? { place } : {}),
    links,
    places: entries.map((entry, slot) => {
      const { at, topics } = byId.get(entry.id)!;
      const date = entry.event?.date ? Date.parse(entry.event.date) : 0;
      const time = date || at;
      const geography = locationPaths.get(entry.id);
      return {
        entry,
        slot,
        ...(time ? { time: { at: time, source: !!date || entry.sources.length > 0 } } : {}),
        atlas: {
          kind: kindFor(entry),
          topics: topics.size ? [...topics] : ["other"],
          ...(geography ? { locations: geography.locations.map(({ id }) => id) } : {}),
          ...(geography?.group ? { locationGroup: geography.group } : {}),
        },
      };
    }),
  };
}
