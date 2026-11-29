import type { MemoryEntry } from "../../shared/project-memory/contracts.js";
import { visibleHarnessText } from "../../shared/harness/text.js";
import type { HarnessMetadata, HarnessMetadataTransaction } from "../harness/ports.js";
import { affectPriority, associationRanks, prefersPositiveRecall } from "./association.js";
import type { ProjectMemoryEvidence, MemoryReader } from "./evidence.js";
import { geographicMemoryRanks } from "./graph/locations.js";
import { projectSemanticGraph } from "./graph/projection.js";
import { graphMemoryRanks } from "./graph/traversal.js";
import type { MaterialCandidates, ProjectMemoryMaterialSearch } from "./material-search.js";
import { personalRecallMatches } from "./personal-recall.js";
import {
  compatibleProjectMemory,
  matchingMemories,
  matchesMemoryEntry,
  projectMemoryMatcher,
  projectMemories,
} from "./projection.js";
import { entryId, namespace, type MemoryConversation, type MemoryRecall } from "./records.js";
import { organizedMemoryLinks } from "./relations.js";
import { memoryCredentialPattern } from "./rules.js";
import { indexedMemoryVersion } from "./search-documents.js";
import type { ProjectMemorySearch } from "./search-index.js";
import type { ProjectTeamMemory } from "./team.js";

type MemoryCandidates = {
  projectId: string;
  hits: ReadonlyMap<string, string>;
  available: boolean;
  salt?: string;
  materials?: MaterialCandidates;
  associations?: Awaited<ReturnType<ProjectMemorySearch["lookup"]>>;
};
const indexedEntry = (entry: Pick<MemoryEntry, "id" | "version">, snapshot?: Pick<MemoryCandidates, "salt" | "hits">) =>
  !!entry.version &&
  !!snapshot?.salt &&
  snapshot.hits.get(entry.id) === indexedMemoryVersion(snapshot.salt, entry.version);

/** Finds candidates and builds the bounded context sent to a Harness. */
export class ProjectMemoryRetrieval {
  private readonly reader: MemoryReader;

  constructor(
    private readonly metadata: Pick<HarnessMetadata, "transaction" | "read" | "list">,
    private readonly evidence: ProjectMemoryEvidence,
    private readonly team: Pick<ProjectTeamMemory, "catalog">,
    private readonly readableScope: (
      conversation: MemoryConversation,
      reader: MemoryReader,
    ) => Promise<(MemoryConversation & { projectId: string }) | null>,
    private readonly now: () => number,
    private readonly search?: Pick<ProjectMemorySearch, "lookup">,
    private readonly associations?: Pick<ProjectMemorySearch, "lookup">,
    private readonly materialSearch?: Pick<ProjectMemoryMaterialSearch, "lookup" | "find" | "results">,
  ) {
    this.reader = { get: (id) => metadata.read(id), list: (kind, owner) => metadata.list(kind, owner) };
  }

  async prepareRecall(conversation: MemoryConversation, text: string): Promise<MemoryCandidates | undefined> {
    if (!this.search || !text.trim()) return;
    try {
      const scoped = await this.readableScope(conversation, this.reader);
      if (!scoped) return;
      const [conventions, materials, associations] = await Promise.all([
        this.search.lookup(scoped.owner, scoped.projectId, text),
        this.materialSearch?.lookup(scoped.owner, scoped.projectId, text).catch(() => undefined),
        this.associations?.lookup(scoped.owner, scoped.projectId, visibleHarnessText(text)).catch(() => undefined),
      ]);
      return { projectId: scoped.projectId, ...conventions, materials, associations };
    } catch {
      return;
    }
  }

  async find(owner: string, project: string, query: string) {
    if (!query) return (await this.evidence.catalog(owner, project, true)).filter(({ state }) => state !== "conflict");
    const [direct, associations] = await Promise.all([
      this.search?.lookup(owner, project, query, 1400),
      this.associations?.lookup(owner, project, visibleHarnessText(query), 1400),
    ]);
    const matchesLocal = ({ key, scope, title }: Pick<MemoryEntry, "key" | "scope" | "title">) =>
      [key, scope, title].some((text) => text?.toLowerCase().includes(query));
    const { groups } = await this.metadata.transaction((tx) =>
      this.evidence.read(owner, project, tx, {
        select: (row) => {
          const id = entryId(row.key, row.scope);
          return !!(direct?.hits.has(id) || associations?.hits.has(id) || (!this.search && matchesLocal(row)));
        },
        includeEpisodes: true,
        withGraph: true,
      }),
    );
    const entries = projectMemories(groups).filter(({ state }) => state === "active");
    const active = new Map(entries.map((item) => [item.id, item]));
    const results = new Map<string, MemoryEntry>();
    if (!this.search) for (const item of entries.filter(matchesLocal)) results.set(item.id, item);
    for (const id of direct?.hits.keys() ?? []) {
      const item = active.get(id);
      if (item && indexedEntry(item, direct)) results.set(id, item);
    }
    const ranks = associationRanks(query, entries, (entry) => indexedEntry(entry, associations), this.now());
    const graph = projectSemanticGraph(namespace(owner, project), entries, groups);
    for (const [id, rank] of geographicMemoryRanks(graph.entries, graph.links, graph.lookup, query))
      ranks.set(id, Math.max(ranks.get(id) ?? 0, rank));
    for (const [id, rank] of graphMemoryRanks(graph, query, [...results.keys()].slice(0, 2), true)) {
      if (!ranks.has(id)) ranks.set(id, rank);
    }
    const represented = new Set(
      [...results.values()].flatMap(({ sources }) =>
        sources.map(({ conversationId, messageId }) => conversationId + ":" + messageId),
      ),
    );
    for (const [id] of [...ranks].sort((left, right) => right[1] - left[1]).slice(0, 12)) {
      const entry = active.get(id)!;
      if (
        entry.episode &&
        entry.sources.some(({ conversationId, messageId }) => represented.has(conversationId + ":" + messageId))
      )
        continue;
      if (!results.has(id)) results.set(id, entry);
    }
    return [...results.values()];
  }

  async recall(
    tx: HarnessMetadataTransaction,
    conversation: MemoryConversation,
    text: string,
    existing: readonly MemoryRecall[],
    candidates?: MemoryCandidates,
    precedingUserMessages: readonly string[] = [],
  ) {
    const query = visibleHarnessText(text);
    const matchesPrompt = projectMemoryMatcher(query);
    if (!matchesPrompt) return [];
    const personal = personalRecallMatches(text, precedingUserMessages);
    const scoped = await this.readableScope(conversation, tx).catch(() => null);
    if (!scoped) return [];
    const { projectId } = scoped;
    if (candidates && candidates.projectId !== projectId) return [];
    try {
      const { entries: shared } = await this.team.catalog(projectId, tx, { matches: matchesPrompt });
      const associations = candidates?.associations;
      const { groups } = await this.evidence.read(conversation.owner, projectId, tx, {
        includeEpisodes: !!associations?.hits.size,
        withGraph: true,
        select: (entry) =>
          matchesMemoryEntry(entry, matchesPrompt) ||
          candidates?.hits.has(entryId(entry.key, entry.scope)) ||
          associations?.hits.has(entryId(entry.key, entry.scope)) ||
          (personal?.(entry) ?? -1) >= 0,
      });
      const entries = projectMemories(groups);
      const ranks = associationRanks(text, entries, (entry) => indexedEntry(entry, associations), this.now());
      const seeds = entries
        .filter((entry) => !entry.episode && ranks.has(entry.id) && ranks.get(entry.id)! >= 0.4)
        .sort((a, b) => ranks.get(b.id)! - ranks.get(a.id)!)
        .slice(0, 2);
      const linked = new Set(
        seeds.flatMap(({ id }) =>
          (groups.get(id) ?? []).flatMap(
            ({ relations }) => relations?.filter(({ kind }) => kind !== "unlink").map(({ target }) => target) ?? [],
          ),
        ),
      );
      if (linked.size) {
        const { groups: neighbors } = await this.evidence.read(conversation.owner, projectId, tx, {
          select: ({ key, scope }) => linked.has(entryId(key, scope)) && !groups.has(entryId(key, scope)),
        });
        entries.push(...projectMemories(neighbors));
        const active = new Map(entries.filter(({ state }) => state === "active").map((entry) => [entry.id, entry]));
        const paths = organizedMemoryLinks(active, groups);
        for (const { id } of seeds) {
          for (const link of (paths.get(id) ?? []).slice(0, 2)) {
            if (!ranks.has(link.to)) ranks.set(link.to, ranks.get(id)! * 0.55);
          }
        }
      }
      const graph = projectSemanticGraph(namespace(conversation.owner, projectId), entries, groups);
      for (const [id, rank] of geographicMemoryRanks(graph.entries, graph.links, graph.lookup, query))
        ranks.set(id, Math.max(ranks.get(id) ?? 0, rank));
      for (const [id, rank] of graphMemoryRanks(
        graph,
        text,
        seeds.map(({ id }) => id),
      )) {
        if (!ranks.has(id)) ranks.set(id, rank);
      }
      const allowed = compatibleProjectMemory(entries, shared);
      const matches = (entry: MemoryEntry) => entry.team || !this.search || indexedEntry(entry, candidates);
      const seen = new Set<string>();
      return matchingMemories(
        allowed,
        matchesPrompt,
        conversation.id,
        matches,
        personal,
        existing,
        ranks,
        prefersPositiveRecall(text) ? affectPriority : undefined,
      )
        .filter((entry) => {
          const key = entryId(entry.key, entry.scope);
          if (seen.has(key)) return false;
          seen.add(key);
          return true;
        })
        .map((entry) => {
          const preview = groups
            .get(entry.id)
            ?.find(
              (row) =>
                row.preview &&
                entry.sources.some(
                  ({ conversationId, messageId }) =>
                    conversationId === row.conversationId && messageId === row.messageId,
                ),
            )?.preview;
          return { ...entry, projectId, ...(preview ? { preview } : {}) };
        });
    } catch {
      return [];
    }
  }

  async recallMaterials(
    conversation: MemoryConversation,
    text: string,
    existing: readonly MemoryRecall[],
    candidates?: MemoryCandidates,
    reader: MemoryReader = this.reader,
  ) {
    if (!this.materialSearch || !candidates?.materials?.hits.size) return [];
    const scoped = await this.readableScope(conversation, reader).catch(() => null);
    if (!scoped || scoped.projectId !== candidates.projectId) return [];
    try {
      const matches = await this.materialSearch.results(
        scoped.owner,
        scoped.projectId,
        text,
        candidates.materials,
        reader,
        3,
        (id, version) => existing.some((reference) => reference.id === id && reference.version === version),
      );
      return matches.filter(({ material, file }) => !memoryCredentialPattern.test(material.title + " " + file.name));
    } catch {
      return [];
    }
  }

  async findMaterials(owner: string, project: string, query: string) {
    if (!query || !this.materialSearch) return undefined;
    try {
      return await this.materialSearch.find(owner, project, query, this.reader);
    } catch {
      return { state: "unavailable" as const, hits: [] };
    }
  }
}
