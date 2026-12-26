import { ledgerKind, replay, type Batch } from "./consolidation-ledger.js";
import type { RecordStore, RecordTransaction, StoredRecord } from "../storage-records/contracts.js";
import { decode } from "./storage/values.js";
import { applyMemoryResolutions, resolvedConflictKind, type MemoryResolution } from "./conflict-worker.js";
import { groupMemoryEvidence, projectMemories } from "./projection.js";
import {
  compareMemoryOrder,
  entryId,
  evidenceKind,
  namespace,
  replacementKind,
  type MemoryEvidence,
  type MemoryOrder,
} from "./records.js";

export type MemoryReader = Pick<RecordTransaction, "get" | "list">;
type EntrySelector = (row: Pick<MemoryEvidence, "key" | "scope" | "title">) => boolean;

/** Reads the effective evidence in one project and suppresses retired sources and versions. */
export class ProjectMemoryEvidence {
  constructor(
    private readonly metadata: RecordStore,
    private readonly sourceGeneration: (
      owner: string,
      projectId: string,
      conversationId: string,
      reader: MemoryReader,
    ) => Promise<number | null>,
    private readonly validLegacy: (projectId: string, source: { id: string; cwd: string }) => Promise<boolean>,
  ) {}

  async visible(owner: string, project: string, generations: Map<string, number | null>, reader: MemoryReader) {
    for (const [id, g] of generations)
      if ((await this.sourceGeneration(owner, project, id, reader)) !== g) return false;
    return true;
  }
  catalog(owner: string, projectId: string, history = false) {
    return this.metadata.transaction(async (tx) => {
      const { evidence, groups, dismissed } = await this.read(owner, projectId, tx);
      const current = projectMemories(groups);
      if (!history) return current;
      for (const [id, group] of groupMemoryEvidence(evidence, new Map())) {
        if (groups.has(id) || dismissed.has(id)) continue;
        const first = group[0]!;
        current.push({
          id,
          key: first.key,
          scope: first.scope,
          state: "withdrawn",
          value: null,
          version: null,
          sources: [],
        });
      }
      return current;
    });
  }

  async entries(
    owner: string,
    projectId: string,
    reader: MemoryReader,
    select?: EntrySelector,
    includeEpisodes = false,
  ) {
    const { groups } = await this.read(owner, projectId, reader, { select, includeEpisodes });
    return projectMemories(groups);
  }

  async read(
    owner: string,
    projectId: string,
    reader: MemoryReader,
    options: {
      rows?: StoredRecord[];
      select?: EntrySelector;
      recall?: EntrySelector;
      includeEpisodes?: boolean;
      withGraph?: boolean;
      at?: number;
    } = {},
  ) {
    const bucket = namespace(owner, projectId);
    const batches = (await reader.list(ledgerKind, bucket)).map((r) => decode<Batch>(r)!);
    const involved = new Set(batches.flatMap((b) => b.changes.flatMap((c) => c.ids)));
    const rows = options.rows ?? (await reader.list(evidenceKind, bucket));
    const at = options.at;
    const replacements = new Map(
      (await reader.list(replacementKind, bucket)).flatMap((row) => {
        const { entry, order } = decode<{ entry: string; order: MemoryOrder }>(row)!;
        return at === undefined || order.recordedAt <= at ? [[entry, order] as const] : [];
      }),
    );
    const generations = new Map<string, number | null>();
    const legacyAccess = new Map<string, boolean>();
    const eligible: MemoryEvidence[] = [];
    const records = rows.map((row) => decode<MemoryEvidence>(row)!);
    const keys = options.recall && recallKeys(records, options.recall, involved);
    const graphIds = options.withGraph
      ? new Set(records.filter(({ graph }) => graph).map(({ key, scope }) => entryId(key, scope)))
      : undefined;
    for (const evidence of records) {
      if (at !== undefined) {
        if (evidence.recordedAt > at) continue;
        const id = entryId(evidence.key, evidence.scope);
        const replacement = replacements.get(id);
        if (evidence.replaces && (!replacement || compareMemoryOrder(evidence, replacement) > 0))
          replacements.set(id, evidence);
      }
      if (keys && !keys.has(evidence.key)) continue;
      if (evidence.episode && !options.includeEpisodes) continue;
      if (
        options.select &&
        !options.select(evidence) &&
        !involved.has(entryId(evidence.key, evidence.scope)) &&
        !graphIds?.has(entryId(evidence.key, evidence.scope))
      )
        continue;
      if (!evidence.conversationId) {
        if (evidence.legacy) {
          const key = JSON.stringify(evidence.legacy);
          if (!legacyAccess.has(key)) legacyAccess.set(key, await this.validLegacy(projectId, evidence.legacy));
          if (legacyAccess.get(key)) eligible.push(evidence);
        } else if (evidence.packageId) eligible.push(evidence);
        continue;
      }
      if (!generations.has(evidence.conversationId)) {
        generations.set(
          evidence.conversationId,
          await this.sourceGeneration(owner, projectId, evidence.conversationId, reader),
        );
      }
      if (generations.get(evidence.conversationId) === evidence.generation) eligible.push(evidence);
    }
    const resolutions = new Map(
      (await reader.list(resolvedConflictKind, bucket))
        .filter((row) => at === undefined || row.updatedAt <= at)
        .map((row) => {
          const { entry, ...resolution } = decode<MemoryResolution & { entry: string }>(row)!;
          return [entry, resolution] as const;
        }),
    );
    const result = applyMemoryResolutions(groupMemoryEvidence(eligible, replacements), resolutions);
    const effective = replay(result.groups, batches, at);
    for (const batch of batches)
      for (const [i, change] of batch.changes.entries()) {
        if (effective.get(batch.id)?.[i]?.length)
          for (const id of change.ids) if (!result.groups.has(id)) result.dismissed.add(id);
      }
    if (options.select)
      for (const [id, group] of result.groups)
        if (involved.has(id) && !group.some(options.select) && !graphIds?.has(id)) result.groups.delete(id);
    return { evidence: eligible, ...result, effective, batches, generations, hasLegacy: legacyAccess.size > 0 };
  }
}

// Keep every version and scope of a candidate together for conflict and override checks.
// Explicit links can lead to arbitrary keys, so retain full traversal for linked projects.
function recallKeys(rows: MemoryEvidence[], matches: EntrySelector, involved: Set<string>) {
  const keys = new Set<string>();
  for (const row of rows) {
    if (row.relations?.length) return;
    if (row.graph || row.annotations || matches(row) || involved.has(entryId(row.key, row.scope))) keys.add(row.key);
  }
  return keys;
}
