import { HarnessError } from "../../shared/harness/contracts.js";
import type {
  MemoryModelReview,
  MemoryRemovalImpact,
  MemorySourceConfiguration,
} from "../../shared/project-memory/contracts.js";
import type { RecordStore, RecordTransaction } from "../storage-records/contracts.js";
import type { MemoryReader, ProjectMemoryEvidence } from "./evidence.js";
import type { ProjectMemoryIndexes } from "./indexes.js";
import { modelReviewKind } from "./model-worker.js";
import type { MemoryPolicyStore } from "./policy-store.js";
import { describeMemory } from "./projection.js";
import {
  digest,
  entryId,
  evidenceKind,
  namespace,
  nativeMemorySourceId,
  sourceKey,
  type MemoryConversation,
  type MemoryEvidence,
  type SourcePolicy,
} from "./records.js";
import type { MemorySourceAccess } from "./source-access.js";
import { decode, save } from "./storage/values.js";
import { appendMemoryVersions } from "./timeline.js";

const retractKind = "project-memory-retract";

/** Changes the source policy and fences withdrawn evidence in the caller's transaction. */
export class MemorySourceChanges {
  constructor(
    private readonly metadata: Pick<RecordStore, "transaction" | "list">,
    private readonly evidence: ProjectMemoryEvidence,
    private readonly sources: MemorySourceAccess,
    private readonly policies: Pick<MemoryPolicyStore, "policy">,
    private readonly indexes: ProjectMemoryIndexes,
    private readonly now: () => number,
    private readonly modelsAvailable: boolean,
    private readonly enqueueConflicts: (
      tx: RecordTransaction,
      owner: string,
      projectID: string,
      groups: ReadonlyMap<string, MemoryEvidence[]>,
      affected?: ReadonlySet<string>,
    ) => Promise<void>,
  ) {}

  async configureSource(tx: RecordTransaction, conversation: MemoryConversation, input: MemorySourceConfiguration) {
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

  async retract(tx: RecordTransaction, conversation: MemoryConversation) {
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
        const conversation = await this.sources.storedSource(conversationId, tx);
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

  async withSessionDetachment<T>(
    owner: string,
    project: string,
    session: { kind: "managed" | "native"; id: string },
    detach: () => Promise<T>,
    transaction?: RecordTransaction,
  ) {
    const sourceId = session.kind === "native" ? nativeMemorySourceId(session.id) : session.id;
    const guard = async (tx: RecordTransaction) => {
      const { write, recall } = await this.policies.policy(owner, project, tx);
      if (write || recall) throw new HarnessError("conflict", 409);
      const { evidence } = await this.evidence.read(owner, project, tx, { includeEpisodes: true });
      const hasEvidence = evidence.some(
        ({ conversationId, legacy }) =>
          conversationId === sourceId || (session.kind === "native" && legacy?.id === session.id),
      );
      if (hasEvidence) throw new HarnessError("conflict", 409);
      return detach();
    };
    return transaction ? guard(transaction) : this.metadata.transaction(guard);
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

  async assertRemovalImpact(tx: RecordTransaction, conversation: MemoryConversation, token?: string) {
    if (!token) return;
    const scoped =
      conversation.archivedAt != null && conversation.projectId
        ? await this.sources.retainedSource(conversation.owner, conversation.projectId, conversation.id, tx)
        : await this.sources.scope(conversation);
    if (!scoped || (await this.removalImpact(scoped, tx)).token !== token) throw new HarnessError("conflict", 409);
  }
}
