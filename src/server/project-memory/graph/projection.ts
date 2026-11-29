import type { MemoryEntry, MemoryTerrainLink } from "../../../shared/project-memory/contracts.js";
import type { MemoryEntityMention } from "../../../shared/project-memory/graph.js";
import { digest, type MemoryEvidence } from "../records.js";
import { memorySourceIdentity } from "../relations.js";
import { compareGraphEvidence } from "./temporal.js";

type Source = MemoryEntry["sources"][number];

function normalizedLabel(label: string) {
  return label.normalize("NFKC").trim().toLowerCase().replace(/\s+/gu, " ");
}

function entityId(bucket: string, entry: string, mention: MemoryEntityMention) {
  if (mention.author) return digest([bucket, "author"]);
  if (mention.identity) return digest([bucket, "qualified-entity", mention.kind, normalizedLabel(mention.identity)]);
  // A display name alone is insufficient to merge entities from different memories.
  return digest([bucket, "entity-mention", entry, mention.kind, normalizedLabel(mention.label)]);
}

interface GraphEntity {
  entry: MemoryEntry;
  sources: Map<string, Source>;
  aliases: Set<string>;
}

function graphSources(rows: readonly MemoryEvidence[], entry: MemoryEntry) {
  const sources = new Set(entry.sources.map(memorySourceIdentity));
  return rows
    .filter(
      (row) =>
        row.graph &&
        row.conversationId &&
        row.messageId &&
        sources.has(memorySourceIdentity({ conversationId: row.conversationId, messageId: row.messageId })),
    )
    .sort(compareGraphEvidence);
}

/** Projects roles from currently authorized, source-backed assertions. */
export function projectSemanticGraph(
  bucket: string,
  entries: readonly MemoryEntry[],
  groups: ReadonlyMap<string, MemoryEvidence[]>,
) {
  const nodes = new Map<string, GraphEntity>();
  const links = new Map<string, MemoryTerrainLink>();
  const projected: MemoryEntry[] = [];

  function learnEntity(entry: string, mention: MemoryEntityMention, source: Source) {
    const id = entityId(bucket, entry, mention);
    let actor = nodes.get(id);
    if (!actor) {
      actor = {
        entry: {
          id,
          key: "entity-" + id,
          scope: "project",
          title: mention.label,
          value: mention.author ? mention.label : (mention.identity ?? mention.label),
          state: "active",
          version: id,
          entity: mention.kind,
          sources: [],
        },
        sources: new Map(),
        aliases: new Set(),
      };
      nodes.set(id, actor);
    }
    if (!mention.author)
      for (const term of [mention.label, mention.identity, ...(mention.aliases ?? [])])
        if (term) actor.aliases.add(term);
    actor.sources.set(memorySourceIdentity(source), source);
    return id;
  }

  function link(from: string, to: string, kind: MemoryTerrainLink["kind"], source: Source, quote: string) {
    if (from !== to) links.set(JSON.stringify([from, to, kind]), { from, to, kind, source, quote });
  }

  for (const entry of entries) {
    if (entry.state !== "active") continue;
    const rows = graphSources(groups.get(entry.id) ?? [], entry);
    const roleUpdates = new Map<string, string>();
    for (const row of rows)
      if (row.graph?.event)
        for (const { role, subject } of row.graph.assertions) if (!subject) roleUpdates.set(role, row.id);
    projected.push(entry);
    for (const row of rows) {
      const { graph, conversationId, messageId } = row;
      if (!graph || !conversationId || !messageId) continue;
      const source = { conversationId, messageId };
      for (const { subject, role, object, quote } of graph.assertions) {
        if (graph.event && !subject && roleUpdates.get(role) !== row.id) continue;
        const to = learnEntity(entry.id, object, source);
        const from = subject ? learnEntity(entry.id, subject, source) : entry.id;
        link(from, to, role, source, quote);
        if (subject && role !== "locatedIn") link(entry.id, from, "about", source, quote);
      }
    }
  }
  for (const actor of nodes.values()) projected.push({ ...actor.entry, sources: [...actor.sources.values()] });
  return {
    entries: projected,
    links: [...links.values()],
    lookup: new Map([...nodes].map(([id, { aliases }]) => [id, aliases])),
  };
}
