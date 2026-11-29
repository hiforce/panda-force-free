import { HarnessError } from "../../shared/harness/contracts.js";
import type {
  MemoryManualConvention,
  MemoryModelReview,
  MemoryRemovalImpact,
} from "../../shared/project-memory/contracts.js";
import type { HarnessMetadata, HarnessMetadataTransaction } from "../harness/ports.js";
import { decode, save } from "../harness/records.js";
import type { RecordedMemoryTurn } from "./backfill.js";
import type { MemoryReader, ProjectMemoryEvidence } from "./evidence.js";
import type { ProjectMemoryIndexes } from "./indexes.js";
import { modelReviewKind } from "./model-worker.js";
import type { MemoryPolicyStore } from "./policy-store.js";
import { describeMemory } from "./projection.js";
import {
  compareMemoryOrder,
  conversationKey,
  digest,
  entryId,
  evidenceKey,
  evidenceKind,
  namespace,
  replacementKind,
  sourceKey,
  type MemoryConversation,
  type MemoryEvidence,
  type MemoryOrder,
  type SourcePolicy,
} from "./records.js";
import type { MemorySourceAccess } from "./source-access.js";
import { reserveMemoryPlaces } from "./terrain.js";
import { appendMemoryVersions } from "./timeline.js";

const retractKind = "project-memory-retract";

/** Commits source-backed evidence, versions and invalidations in the caller's transaction. */
export class MemoryEvidenceWriter {
  private readonly reader: MemoryReader;

  constructor(
    private readonly metadata: Pick<HarnessMetadata, "transaction" | "read" | "list">,
    private readonly evidence: ProjectMemoryEvidence,
    private readonly sources: MemorySourceAccess,
    private readonly policies: Pick<MemoryPolicyStore, "effectiveLanguage">,
    private readonly indexes: ProjectMemoryIndexes,
    private readonly now: () => number,
    private readonly modelsAvailable: boolean,
    private readonly enqueueConflicts: (
      tx: HarnessMetadataTransaction,
      owner: string,
      projectID: string,
      groups: ReadonlyMap<string, MemoryEvidence[]>,
      affected?: ReadonlySet<string>,
    ) => Promise<void>,
  ) {
    this.reader = { get: (id) => metadata.read(id), list: (kind, owner) => metadata.list(kind, owner) };
  }

  async configureSource(
    tx: HarnessMetadataTransaction,
    conversation: MemoryConversation,
    input: {
      revision: number;
      write?: boolean | null;
      recall?: boolean | null;
      paused?: boolean;
      revoke: boolean;
      impactToken?: string;
    },
  ) {
    if (conversation.memoryPrivate || !conversation.projectId || conversation.projectId === "personal")
      throw new HarnessError("notFound", 404);
    const prior = await this.sources.source(conversation.id, tx);
    if (input.revision !== prior.revision) throw new HarnessError("conflict", 409);
    if (input.revoke) await this.assertRemovalImpact(tx, conversation, input.impactToken);
    const next: SourcePolicy = {
      ...prior,
      revision: prior.revision + 1,
      write: input.write === undefined ? prior.write : input.write,
      recall: input.recall === undefined ? prior.recall : input.recall,
      generation: prior.generation + Number(input.revoke),
      withdrawnThrough: input.revoke
        ? { throughBytes: conversation.historyBytes, throughSeq: conversation.lastSeq }
        : prior.withdrawnThrough,
    };
    if (input.paused === true && prior.pausedAfterSeq === undefined) next.pausedAfterSeq = conversation.lastSeq;
    if (input.paused === false && prior.pausedAfterSeq !== undefined) {
      const ranges = prior.pausedRanges ?? [];
      const previous = ranges.at(-1);
      const adjacent = previous?.throughSeq === prior.pausedAfterSeq;
      next.pausedRanges = [
        ...(adjacent ? ranges.slice(0, -1) : ranges),
        {
          afterSeq: adjacent ? previous.afterSeq : prior.pausedAfterSeq,
          throughSeq: conversation.lastSeq,
        },
      ];
      delete next.pausedAfterSeq;
    }
    await save(tx, sourceKey(conversation.id), "project-memory-source", conversation.owner, next);
    if (input.revoke) await this.retract(tx, conversation);
    return this.sources.sessionPolicy(next);
  }

  async retract(tx: HarnessMetadataTransaction, conversation: MemoryConversation) {
    const current =
      conversation.archivedAt != null && conversation.projectId
        ? await this.sources.retainedSource(conversation.owner, conversation.projectId, conversation.id, tx)
        : await this.sources.scope(conversation);
    if (!current) return;
    const { owner, projectId } = current;
    const bucket = namespace(owner, projectId);
    const raw = await tx.list(evidenceKind, bucket);
    const affected = new Set<string>();
    let affectedEpisodes = false;
    for (const row of raw) {
      const item = decode<MemoryEvidence>(row)!;
      if (item.conversationId !== conversation.id) continue;
      if (item.episode) affectedEpisodes = true;
      else affected.add(entryId(item.key, item.scope));
    }
    if (!affected.size && !this.modelsAvailable && !affectedEpisodes) return;
    if (affectedEpisodes && !affected.size) await this.indexes.associations?.dirty(tx, owner, projectId);
    if (affected.size) {
      await this.indexes.dirty(tx, owner, projectId);
      const { groups } = await this.evidence.read(owner, projectId, tx, {
        rows: raw,
        select: ({ key, scope }) => affected.has(entryId(key, scope)),
      });
      await this.enqueueConflicts(tx, owner, projectId, groups);
      await appendMemoryVersions(tx, bucket, [...affected], groups, this.now(), "withdraw");
    }
    await save(tx, `memory-retract:${conversation.id}`, retractKind, bucket, {
      conversationId: conversation.id,
    });
  }

  async cleanWithdrawn() {
    const requests = await this.metadata.list(retractKind, undefined, { limit: 8, oldestFirst: true });
    for (const request of requests) {
      const { conversationId } = decode<{ conversationId: string }>(request)!;
      await this.metadata.transaction(async (tx) => {
        if ((await tx.get(request.id))?.revision !== request.revision) return;
        const conversation = decode<MemoryConversation>(await tx.get(conversationKey(conversationId)));
        const source = await this.sources.source(conversationId, tx);
        const retained = conversation?.projectId
          ? await this.sources.retainedSource(conversation.owner, conversation.projectId, conversationId, tx)
          : null;
        const evidence = await tx.list(evidenceKind, request.owner);
        const withdrawn = evidence.filter((record) => {
          const item = decode<MemoryEvidence>(record)!;
          return (
            item.conversationId === conversationId &&
            (!conversation || source.generation !== item.generation || (conversation.archivedAt != null && !retained))
          );
        });
        for (const row of withdrawn.slice(0, 100)) await tx.remove(row.id, row.revision);
        const reviews = (await tx.list(modelReviewKind, request.owner)).filter((row) => {
          const review = decode<MemoryModelReview & { generation: number }>(row)!;
          return (
            review.conversationId === conversationId &&
            (!conversation || conversation.archivedAt != null || review.generation !== source.generation)
          );
        });
        for (const row of reviews.slice(0, 100)) await tx.remove(row.id, row.revision);
        if (withdrawn.length <= 100 && reviews.length <= 100) await tx.remove(request.id, request.revision);
      });
    }
  }

  async recordClaims(
    tx: HarnessMetadataTransaction,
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
            (titleChanged ||
              annotationChanged ||
              graphChanged ||
              rangeChanged ||
              JSON.stringify(updatedRelations) !== JSON.stringify(prior.relations)) &&
            "generation" in prior &&
            prior.generation === job.generation
          ) {
            await save(tx, evidenceKey(id), evidenceKind, bucket, {
              ...prior,
              ...(claim.title ? { title: claim.title } : {}),
              ...(claim.annotations ? { annotations: claim.annotations } : {}),
              ...(claim.graph ? { graph: claim.graph } : {}),
              ...(claim.sourceRange ? { sourceRange: claim.sourceRange } : {}),
              ...(claim.sourceQuote ? { sourceQuote: claim.sourceQuote, sourceSequence: job.seq } : {}),
              ...(updatedRelations?.length ? { relations: updatedRelations } : {}),
            });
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
    tx: HarnessMetadataTransaction,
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
    await this.indexes.dirty(tx, owner, projectId);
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

  async removalImpact(conversation: MemoryConversation, reader?: MemoryReader): Promise<MemoryRemovalImpact> {
    const projectId = conversation.projectId;
    if (!projectId || projectId === "personal") throw new HarnessError("notFound", 404);
    if (!reader)
      return this.metadata.transaction(async (tx) => {
        const current =
          (await this.sources.readSource(conversation.owner, projectId, conversation.id, tx)) ??
          (await this.sources.retainedSource(conversation.owner, projectId, conversation.id, tx));
        if (!current) throw new HarnessError("notFound", 404);
        return this.removalImpact(current, tx);
      });
    const source = await this.sources.source(conversation.id, reader);
    const { groups: before } = await this.evidence.read(conversation.owner, projectId, reader, {
      includeEpisodes: true,
    });
    const impact = { stops: 0, retains: 0, recovers: 0, pauses: 0 };
    const revisions: string[][] = [];
    for (const [id, group] of before) {
      const survivors = group.filter((row) => row.conversationId !== conversation.id);
      if (survivors.length === group.length) continue;
      revisions.push(group.map((row) => row.id).sort());
      if (!survivors.length) impact.stops++;
      else if (describeMemory(id, survivors).state === "conflict") impact.pauses++;
      else if (describeMemory(id, group).state === "conflict") impact.recovers++;
      else impact.retains++;
    }
    revisions.sort((left, right) => left[0]!.localeCompare(right[0]!));
    return {
      ...impact,
      token: digest([conversation.id, conversation.revision, source.revision, revisions]),
    };
  }

  async assertRemovalImpact(tx: HarnessMetadataTransaction, conversation: MemoryConversation, token?: string) {
    if (!token) return;
    const scoped =
      conversation.archivedAt != null && conversation.projectId
        ? await this.sources.retainedSource(conversation.owner, conversation.projectId, conversation.id, tx)
        : await this.sources.scope(conversation);
    if (!scoped || (await this.removalImpact(scoped, tx)).token !== token) throw new HarnessError("conflict", 409);
  }
}
