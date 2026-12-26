import { recover, reportFailure } from "../../shared/operation-diagnostics.js";
import type { MemoryCandidates } from "../conversation-history/memory.js";
import type { MemoryEntry } from "../../shared/project-memory/contracts.js";
import { prioritized } from "./priority.js";
import { visibleHarnessText } from "../../shared/harness/text.js";
import type { RecordStore, RecordTransaction } from "../storage-records/contracts.js";
import { affectPriority, associationRanks, prefersPositiveRecall } from "./association.js";
import type { ProjectMemoryEvidence, MemoryReader } from "./evidence.js";
import { geographicMemoryRanks } from "./graph/locations.js";
import { projectSemanticGraph } from "./graph/projection.js";
import { graphMemoryRanks } from "./graph/traversal.js";
import type { ProjectMemoryMaterialSearch } from "./material-search.js";
import { coreEntries, topicRanks } from "./handbook.js";
import { personalRecallMatches } from "./personal-recall.js";
import {
  compatibleProjectMemory,
  matchesMemoryEntry,
  matchingMemories,
  projectMemoryMatcher,
  projectMemories,
} from "./projection.js";
import { entryId, namespace, type MemoryConversation, type MemoryRecall } from "./records.js";
import { organizedMemoryLinks } from "./relations.js";
import { memoryCredentialPattern } from "./rules.js";
import { indexedMemoryVersion } from "./search-documents.js";
import type { ProjectMemorySearch } from "./search-index.js";
import type { ProjectTeamMemory } from "./team.js";

const indexedEntry = (entry: Pick<MemoryEntry, "id" | "version">, snapshot?: Pick<MemoryCandidates, "salt" | "hits">) =>
  !!entry.version &&
  !!snapshot?.salt &&
  snapshot.hits.get(entry.id) === indexedMemoryVersion(snapshot.salt, entry.version);

/** Finds candidates and builds the bounded context sent to a Harness. */
export class ProjectMemoryRetrieval {
  private readonly reader: MemoryReader;

  constructor(
    private readonly metadata: Pick<RecordStore, "transaction" | "read" | "list">,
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
        this.materialSearch
          ?.lookup(scoped.owner, scoped.projectId, text)
          .catch(recover("project-memory/retrieval#54", undefined)),
        this.associations
          ?.lookup(scoped.owner, scoped.projectId, visibleHarnessText(text))
          .catch(recover("project-memory/retrieval#55", undefined)),
      ]);
      return { projectId: scoped.projectId, ...conventions, materials, associations };
    } catch (error) {
      reportFailure("project-memory/retrieval#58", error);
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
    return prioritized([...results.values()], this.now(), ranks);
  }

  async recall(
    tx: RecordTransaction,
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
    const scoped = await this.readableScope(conversation, tx).catch(recover("project-memory/retrieval#125", null));
    if (!scoped) return [];
    const { projectId } = scoped;
    if (candidates && candidates.projectId !== projectId) return [];
    try {
      const { entries: shared } = await this.team.catalog(projectId, tx, { matches: matchesPrompt });
      const associations = candidates?.associations;
      const { groups } = await this.evidence.read(conversation.owner, projectId, tx, {
        includeEpisodes: !!associations?.hits.size,
        // Follow-ups also rank otherwise unrelated entries against recent messages.
        recall: precedingUserMessages.length
          ? undefined
          : (row) =>
              matchesMemoryEntry(row, matchesPrompt) ||
              (personal?.(row) ?? -1) >= 0 ||
              !!associations?.hits.has(entryId(row.key, row.scope)) ||
              shared.some((e) => e.key === row.key),
      });
      const entries = projectMemories(groups);
      const now = this.now();
      const ranks = recallRanks(
        text,
        query,
        precedingUserMessages,
        entries,
        groups,
        associations,
        now,
        conversation.owner,
        projectId,
      );
      const allowed = prioritized(compatibleProjectMemory(entries, shared), this.now());
      const matches = (entry: MemoryEntry) => entry.team || !this.search || indexedEntry(entry, candidates);
      const seen = new Set<string>();
      const core = coreEntries(
        allowed.filter(
          (e) =>
            !existing.some((r) => r.id === e.id && r.version === e.version) &&
            e.sources.some((s) => s.conversationId !== conversation.id),
        ),
        now,
      );
      const selected = matchingMemories(
        allowed.filter((e) => !core.some((c) => c.id === e.id)),
        matchesPrompt,
        conversation.id,
        matches,
        personal,
        existing,
        ranks,
        prefersPositiveRecall(text) ? affectPriority : undefined,
      );
      return [
        ...selected,
        ...core
          .filter((e) => !selected.some((item) => item.id === e.id))
          .map((e) => ({ ...e, sources: e.sources.filter((s) => s.conversationId !== conversation.id).slice(0, 2) })),
      ]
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
          return {
            ...entry,
            projectId,
            ...(core.some((c) => c.id === entry.id) ? { core: true as const } : {}),
            ...(preview ? { preview } : {}),
          };
        });
    } catch (error) {
      reportFailure("project-memory/retrieval#200", error);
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
    const scoped = await this.readableScope(conversation, reader).catch(recover("project-memory/retrieval#213", null));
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
    } catch (error) {
      reportFailure("project-memory/retrieval#226", error);
      return [];
    }
  }

  async findMaterials(owner: string, project: string, query: string) {
    if (!query || !this.materialSearch) return undefined;
    try {
      return await this.materialSearch.find(owner, project, query, this.reader);
    } catch (error) {
      reportFailure("project-memory/retrieval#235", error);
      return { state: "unavailable" as const, hits: [] };
    }
  }
}

function recallRanks(
  text: string,
  query: string,
  precedingUserMessages: readonly string[],
  entries: ReturnType<typeof projectMemories>,
  groups: Parameters<typeof projectMemories>[0],
  associations: MemoryCandidates["associations"],
  now: number,
  owner: string,
  projectId: string,
) {
  const ranks = associationRanks(
    text,
    entries,
    (entry) =>
      indexedEntry(entry, associations) ||
      (!entry.episode && !!entry.annotations?.path.length && !associations?.available),
    now,
  );
  const context = precedingUserMessages
    .slice(-2)
    .map((m) => m.slice(-360))
    .join(" ");
  if (context) {
    const recent = associationRanks(context, entries, (e) => !e.episode, now);
    for (const [id, score] of recent) ranks.set(id, (ranks.get(id) ?? 0) + score * (ranks.has(id) ? 0.7 : 0.38));
  }
  topicRanks(entries, ranks);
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
    const active = new Map(entries.filter(({ state }) => state === "active").map((entry) => [entry.id, entry]));
    const paths = organizedMemoryLinks(active, groups);
    for (const { id } of seeds) {
      for (const link of (paths.get(id) ?? []).slice(0, 2)) {
        if (!ranks.has(link.to)) ranks.set(link.to, ranks.get(id)! * 0.55);
      }
    }
  }
  const graph = projectSemanticGraph(namespace(owner, projectId), entries, groups);
  for (const [id, rank] of geographicMemoryRanks(graph.entries, graph.links, graph.lookup, query))
    ranks.set(id, Math.max(ranks.get(id) ?? 0, rank));
  for (const [id, rank] of graphMemoryRanks(
    graph,
    text,
    seeds.map(({ id }) => id),
  )) {
    if (!ranks.has(id)) ranks.set(id, rank);
  }
  return ranks;
}
