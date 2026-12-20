import { HarnessError } from "../../shared/harness/contracts.js";
import type { MemoryManualConvention } from "../../shared/project-memory/contracts.js";
import type { RecordStore, RecordTransaction } from "../storage-records/contracts.js";
import { decode, save } from "./storage/values.js";
import type { RecordedMemoryTurn } from "./backfill.js";
import type { MemoryReader, ProjectMemoryEvidence } from "./evidence.js";
import type { ProjectMemoryIndexes } from "./indexes.js";
import type { MemoryPolicyStore } from "./policy-store.js";
import {
  compareMemoryOrder,
  digest,
  entryId,
  evidenceKey,
  evidenceKind,
  namespace,
  replacementKind,
  type MemoryEvidence,
  type MemoryJob,
  type MemoryOrder,
} from "./records.js";
import type { MemoryClaim } from "./rules.js";
import type { MemorySourceAccess } from "./source-access.js";
import { reserveMemoryPlaces } from "./terrain.js";
import { appendMemoryVersions } from "./timeline.js";

function refinedEvidence(prior: MemoryEvidence, claim: MemoryClaim, job: MemoryJob) {
  if (!("generation" in prior) || prior.generation !== job.generation) return;
  const relations = new Map(
    [...(prior.relations ?? []), ...(claim.relations ?? [])].map((link) => [link.target, link]),
  );
  const titleChanged = claim.title !== undefined && claim.title !== prior.title;
  const annotationChanged =
    claim.annotations !== undefined && digest(claim.annotations) !== digest(prior.annotations ?? null);
  const graphChanged = claim.graph !== undefined && digest(claim.graph) !== digest(prior.graph ?? null);
  const rangeChanged =
    claim.sourceRange !== undefined && digest(claim.sourceRange) !== digest(prior.sourceRange ?? null);
  const updatedRelations = claim.relations?.length ? [...relations.values()].slice(-3) : prior.relations;
  if (
    !titleChanged &&
    !annotationChanged &&
    !graphChanged &&
    !rangeChanged &&
    JSON.stringify(updatedRelations) === JSON.stringify(prior.relations)
  )
    return;
  return {
    ...prior,
    ...(claim.title ? { title: claim.title } : {}),
    ...(claim.annotations ? { annotations: claim.annotations } : {}),
    ...(claim.graph ? { graph: claim.graph } : {}),
    ...(claim.sourceRange ? { sourceRange: claim.sourceRange } : {}),
    ...(claim.sourceQuote ? { sourceQuote: claim.sourceQuote, sourceSequence: job.seq } : {}),
    ...(updatedRelations?.length ? { relations: updatedRelations } : {}),
  };
}

/** Commits source-backed evidence, versions and invalidations in the caller's transaction. */
export class MemoryEvidenceWriter {
  private readonly reader: MemoryReader;

  constructor(
    private readonly metadata: Pick<RecordStore, "transaction" | "read" | "list">,
    private readonly evidence: ProjectMemoryEvidence,
    private readonly sources: MemorySourceAccess,
    private readonly policies: Pick<MemoryPolicyStore, "effectiveLanguage">,
    private readonly indexes: ProjectMemoryIndexes,
    private readonly now: () => number,
    private readonly enqueueConflicts: (
      tx: RecordTransaction,
      owner: string,
      projectID: string,
      groups: ReadonlyMap<string, MemoryEvidence[]>,
      affected?: ReadonlySet<string>,
    ) => Promise<void>,
  ) {
    this.reader = { get: (id) => metadata.read(id), list: (kind, owner) => metadata.list(kind, owner) };
  }

  async recordClaims(
    tx: RecordTransaction,
    { owner, projectId }: { owner: string; projectId: string },
    turns: readonly RecordedMemoryTurn[],
  ) {
    const bucket = namespace(owner, projectId);
    const affected = new Map<string, { key: string; id: string }>();
    const replaced = new Set<string>();
    let added = 0;
    let changedEpisodes = false;
    const languageRevision = turns.find((turn) => turn.languageRevision !== undefined)?.languageRevision;
    if (
      languageRevision !== undefined &&
      languageRevision !== (await this.policies.effectiveLanguage(owner, projectId, tx)).revision
    )
      throw new HarnessError("conflict", 409);
    const expected = new Map(
      turns.flatMap((turn) =>
        [...(turn.expected ? [turn.expected] : []), ...(turn.expectedRelations ?? [])].map(
          ({ id, version }) => [id, version] as const,
        ),
      ),
    );
    if (expected.size) {
      const current = await this.evidence.entries(owner, projectId, tx, ({ key, scope }) =>
        expected.has(entryId(key, scope)),
      );
      const versions = new Map(current.map(({ id, version }) => [id, version]));
      if ([...expected].some(([id, version]) => (versions.get(id) ?? null) !== version))
        throw new HarnessError("conflict", 409);
    }
    for (const { job, claims } of turns) {
      for (const claim of claims) {
        const id = digest([owner, projectId, job.messageId, claim.key, claim.scope, claim.value]);
        const prior = decode<MemoryEvidence>(await tx.get(evidenceKey(id)));
        if (prior) {
          const next = refinedEvidence(prior, claim, job);
          if (next) {
            await save(tx, evidenceKey(id), evidenceKind, bucket, next);
            if (claim.episode) {
              changedEpisodes = true;
            } else {
              const entry = entryId(claim.key, claim.scope);
              affected.set(entry, { key: claim.key, id: entry });
            }
          }
          continue;
        }
        const entry = entryId(claim.key, claim.scope);
        const evidence: MemoryEvidence = {
          ...claim,
          id,
          conversationId: job.conversationId,
          messageId: job.messageId,
          generation: job.generation,
          recordedAt: job.createdAt,
          sourceSequence: job.seq,
          throughBytes: job.throughBytes,
        };
        await save(tx, evidenceKey(id), evidenceKind, bucket, evidence);
        if (claim.episode) {
          changedEpisodes = true;
          continue;
        }
        added++;
        affected.set(entry, { key: claim.key, id: entry });
        if (claim.replaces) {
          const key = `memory-replace:${bucket}:${entry}`;
          const previous = decode<{ order: MemoryOrder }>(await tx.get(key));
          if (!previous || compareMemoryOrder(evidence, previous.order) > 0) {
            replaced.add(entry);
            await save(tx, key, replacementKind, bucket, {
              entry,
              order: { id: evidence.id, recordedAt: evidence.recordedAt },
            });
          }
        }
      }
    }
    if (affected.size) await this.refreshClaims(tx, owner, projectId, affected, replaced);
    if (changedEpisodes && !affected.size) await this.indexes.associations?.dirty(tx, owner, projectId);
    return added;
  }

  async refreshClaims(
    tx: RecordTransaction,
    owner: string,
    projectId: string,
    affected: Map<string, { key: string; id: string }>,
    replaced?: Set<string>,
  ) {
    const bucket = namespace(owner, projectId);
    await reserveMemoryPlaces(tx, bucket, [...affected.values()]);
    const { groups } = await this.evidence.read(owner, projectId, tx, {
      select: ({ key, scope }) => affected.has(entryId(key, scope)),
    });
    await this.enqueueConflicts(tx, owner, projectId, groups);
    await this.indexes.dirty(tx, owner, projectId, false, [...affected.keys()]);
    await appendMemoryVersions(tx, bucket, [...affected.keys()], groups, this.now(), "learn", replaced);
  }

  async legacyRecords(owner: string, projectId: string, nativeId: string, reader: MemoryReader = this.reader) {
    const rows = await reader.list(evidenceKind, namespace(owner, projectId));
    return rows.flatMap((row) => {
      const entry = decode<MemoryEvidence>(row)!;
      return entry.legacy?.id === nativeId ? [{ key: entry.key, scope: entry.scope, value: entry.value }] : [];
    });
  }

  async saveLegacy(
    owner: string,
    projectId: string,
    legacy: { id: string; cwd: string },
    claims: readonly MemoryManualConvention[],
  ) {
    const bucket = namespace(owner, projectId);
    const records = await this.metadata.transaction(async (tx) => {
      if (!(await this.sources.validLegacy(projectId, legacy))) throw new HarnessError("notFound", 404);
      const affected = new Map<string, { key: string; id: string }>();
      for (const claim of claims) {
        const id = digest([bucket, "legacy-convention", legacy.id, claim.key, claim.scope, claim.value]);
        if (await tx.get(evidenceKey(id))) continue;
        const evidence: MemoryEvidence = { ...claim, id, legacy, replaces: false, recordedAt: this.now() };
        await save(tx, evidenceKey(id), evidenceKind, bucket, evidence);
        const entry = entryId(claim.key, claim.scope);
        affected.set(entry, { key: claim.key, id: entry });
      }
      if (affected.size) await this.refreshClaims(tx, owner, projectId, affected);
      return this.legacyRecords(owner, projectId, legacy.id, tx);
    });
    this.indexes.wake();
    return records;
  }
}
