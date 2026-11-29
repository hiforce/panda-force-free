import { errorCode, errorStatus } from "../../shared/errors.js";
import { HarnessError, type HarnessAttachment } from "../../shared/harness/contracts.js";
import type { MemoryImagePreview, MemoryModelReview } from "../../shared/project-memory/contracts.js";
import type { HarnessHistory, HarnessMetadata, HarnessMetadataTransaction } from "../harness/ports.js";
import { decode } from "../harness/records.js";
import { MemoryBackfills } from "./backfill.js";
import type { MemoryEvidenceWriter } from "./evidence-writer.js";
import type { MemoryReader as Reader, ProjectMemoryEvidence } from "./evidence.js";
import type { ModelReviewPort } from "./model-review.js";
import { modelReviewKind } from "./model-worker.js";
import {
  MemoryOrganizations,
  memoryOrganizationLookbackMs,
  organizeHistoryPage,
  type MemoryOrganizationBoundary,
} from "./organization-worker.js";
import type { MemoryPolicyStore } from "./policy-store.js";
import { projectMemories } from "./projection.js";
import { namespace, type MemoryConversation } from "./records.js";
import { organizedMemoryLinks } from "./relations.js";
import { automaticMemoryAllowed, type MemorySourceAccess, type ScopedConversation } from "./source-access.js";

export type CaptureMemoryImage = (
  cwd: string,
  attachment: HarnessAttachment,
) => Promise<MemoryImagePreview | undefined>;

/** Runs authored-message organization and explicit backfills under the same source boundary. */
export class MemoryOrganizationJobs {
  readonly queue: MemoryOrganizations;
  readonly backfills: MemoryBackfills;
  private readonly reader: Reader;
  private processing?: Promise<void>;
  private backfillProcessing?: Promise<void>;

  constructor(
    private readonly metadata: HarnessMetadata,
    history: HarnessHistory,
    private readonly sources: MemorySourceAccess,
    private readonly policies: MemoryPolicyStore,
    private readonly evidence: ProjectMemoryEvidence,
    private readonly writer: MemoryEvidenceWriter,
    private readonly now: () => number,
    private readonly signal: AbortSignal,
    private readonly models?: ModelReviewPort,
    private readonly captureImage?: CaptureMemoryImage,
  ) {
    this.reader = { get: (id) => metadata.read(id), list: (kind, owner) => metadata.list(kind, owner) };
    this.backfills = new MemoryBackfills(
      metadata,
      history,
      now,
      (destination, reader) => this.backfillScope(destination, reader),
      (tx, destination, turns) => this.writer.recordClaims(tx, destination, turns),
      (input) =>
        organizeHistoryPage({
          ...input,
          history,
          reader: this.reader,
          models,
          entries: () => this.organizerEntries(input.owner, input.projectId),
          preferences: () => this.policies.effectiveLanguage(input.owner, input.projectId),
          captureImage: this.captureImage ? (item) => this.memoryPreview(input, item) : undefined,
        }),
    );
    this.queue = new MemoryOrganizations(
      metadata,
      now,
      (work, reader) => this.organizationScope(work, reader),
      async (work, selection, signal) => {
        const page = await history.scanUserMessages(work.owner, work.conversationId, work.throughBytes, work.fromBytes);
        const turns = await organizeHistoryPage({
          ...work,
          selection,
          nextBytes: page.nextBytes,
          items: page.messages.filter(({ message }) => message.createdAt >= now() - memoryOrganizationLookbackMs),
          signal,
          eligible: async () => !!(await this.organizationScope(work, this.reader)),
          history,
          models,
          reader: this.reader,
          entries: () => this.organizerEntries(work.owner, work.projectId),
          preferences: () => this.policies.effectiveLanguage(work.owner, work.projectId),
          captureImage: this.captureImage ? (item) => this.memoryPreview(work, item) : undefined,
        });
        return { nextBytes: page.nextBytes, turns };
      },
      (tx, work, turns) => this.writer.recordClaims(tx, work, turns),
    );
  }

  wake() {
    this.backfillProcessing ??= this.backfills
      .processReady(this.signal)
      .catch(() => {})
      .finally(() => {
        this.backfillProcessing = undefined;
      });
    this.processing ??= this.processPending()
      .catch(() => {})
      .finally(() => {
        this.processing = undefined;
      });
  }

  async close() {
    await Promise.all([this.processing, this.backfillProcessing]);
  }

  async organizationBoundary(
    tx: HarnessMetadataTransaction,
    conversation: ScopedConversation,
    seq: number,
  ): Promise<MemoryOrganizationBoundary | undefined> {
    if (conversation.memoryPrivate) return;
    const { owner, id: conversationId, projectId, historyBytes: fromBytes, checkpoint } = conversation;
    const policy = await this.policies.policy(owner, projectId, tx);
    const source = await this.sources.source(conversationId, tx);
    if (
      !this.models?.organize ||
      !policy.model.enabled ||
      !policy.model.selection ||
      !(source.write ?? policy.write) ||
      !automaticMemoryAllowed(source, seq) ||
      (checkpoint && seq <= checkpoint.throughSeq)
    )
      return;
    return {
      owner,
      projectId,
      conversationId,
      fromBytes,
      sourceRevision: source.revision,
      policyRevision: policy.revision,
      generation: source.generation,
    };
  }

  private async organizationScope(
    work: MemoryOrganizationBoundary & { throughBytes: number; seq: number },
    reader: Reader,
  ) {
    const conversation = await this.sources.readSource(work.owner, work.projectId, work.conversationId, reader);
    if (
      !conversation ||
      work.throughBytes > conversation.historyBytes ||
      (conversation.checkpoint && work.fromBytes < conversation.checkpoint.throughBytes)
    )
      return null;
    const policy = await this.policies.policy(work.owner, work.projectId, reader);
    const source = await this.sources.source(work.conversationId, reader);
    if (
      !policy.model.enabled ||
      !policy.model.selection ||
      !(source.write ?? policy.write) ||
      !automaticMemoryAllowed(source, work.seq) ||
      policy.revision !== work.policyRevision ||
      source.revision !== work.sourceRevision ||
      source.generation !== work.generation
    )
      return null;
    try {
      await this.sources.authorize(conversation, "contribute");
    } catch (error) {
      if ([403, 404].includes(errorStatus(error)) || ["forbidden", "notFound"].includes(errorCode(error))) return null;
      throw error;
    }
    return policy.model.selection;
  }

  private async memoryPreview(
    input: { owner: string; projectId: string; conversationId: string },
    attachment: HarnessAttachment,
  ) {
    const source = await this.sources.readSource(input.owner, input.projectId, input.conversationId, this.reader);
    if (!source) return;
    await this.sources.authorize(source, "contribute");
    return this.captureImage?.(source.cwd, attachment);
  }

  async registeredBackfill(
    owner: string,
    projectId: string,
    id: string,
    request?: { days: 7 | 30; requestId: unknown },
  ) {
    const conversation = await this.sources.readSource(owner, projectId, id, this.reader);
    if (!conversation) throw new HarnessError("notFound", 404);
    await this.sources.authorize(conversation, request ? "contribute" : "read");
    if (!request) return this.backfills.view(conversation);
    const task = await this.backfills.start(conversation, request);
    if (task.state === "queued") this.wake();
    return task;
  }

  private async backfillScope(destination: { owner: string; projectId: string; id: string }, reader: Reader) {
    const { owner, projectId, id } = destination;
    const current = await this.sources.readSource(owner, projectId, id, reader);
    if (!current) return { availability: "forbidden" } as const;
    try {
      await this.sources.authorize(current, "contribute");
    } catch (error) {
      if (["forbidden", "notFound"].includes(errorCode(error)) || [403, 404].includes(errorStatus(error)))
        return { availability: "forbidden" } as const;
      throw error;
    }
    const source = await this.sources.source(id, reader);
    const policy = await this.policies.policy(owner, projectId, reader);
    if (source.pausedAfterSeq !== undefined) return { availability: "paused" } as const;
    if (!(source.write ?? policy.write) || !policy.model.enabled || !policy.model.selection || !this.models?.organize)
      return { availability: "writeDisabled" } as const;
    if (!current.checkpoint || (source.generation > 0 && !source.withdrawnThrough))
      return { availability: "boundaryUnavailable" } as const;
    const lower =
      source.withdrawnThrough && source.withdrawnThrough.throughBytes > current.checkpoint.throughBytes
        ? source.withdrawnThrough
        : current.checkpoint;
    if (lower.throughBytes > current.historyBytes || lower.throughSeq > current.lastSeq)
      return { availability: "boundaryUnavailable" } as const;
    return {
      availability: "available" as const,
      selection: policy.model.selection,
      lower,
      throughBytes: current.historyBytes,
      activeRunId: current.activeRunId,
      generation: source.generation,
      sourceRevision: source.revision,
      policyRevision: policy.revision,
      pausedRanges: source.pausedRanges ?? [],
    };
  }

  async processPending() {
    await this.writer.cleanWithdrawn();
    if (this.models?.organize) await this.queue.processNext(this.signal);
  }

  modelReviews(owner: string, projectId: string) {
    return this.metadata.transaction(async (tx) => {
      const reviews: MemoryModelReview[] = [];
      const rows = await tx.list(modelReviewKind, namespace(owner, projectId), { limit: 32 });
      for (const row of rows) {
        if (row.updatedAt <= this.now()) continue;
        const { generation, ...review } = decode<MemoryModelReview & { generation: number }>(row)!;
        const source = await this.sources.readSource(owner, projectId, review.conversationId, tx);
        if (!source || (await this.sources.source(source.id, tx)).generation !== generation) continue;
        try {
          await this.sources.authorize(source);
          reviews.push(review);
        } catch {}
      }
      return reviews;
    });
  }

  private organizerEntries(owner: string, projectId: string) {
    return this.metadata.transaction(async (tx) => {
      const { groups } = await this.evidence.read(owner, projectId, tx);
      const entries = projectMemories(groups).slice(0, 80);
      const active = new Map(entries.filter(({ state }) => state === "active").map((item) => [item.id, item]));
      const links = organizedMemoryLinks(active, groups);
      return entries.map(({ id, key, scope, title, value, version, event }) => ({
        ...(event ? { event } : {}),
        key,
        scope,
        title,
        value,
        version,
        relations: links
          .get(id)
          ?.slice(0, 3)
          .map(({ to, kind }) => {
            const target = active.get(to)!;
            return { key: target.key, scope: target.scope, kind };
          }),
      }));
    });
  }

  async retryFailed(conversation: MemoryConversation) {
    if (!conversation.projectId) throw new HarnessError("notFound", 404);
    const projectId = conversation.projectId;
    return this.metadata.transaction(async (tx) => {
      const current = await this.sources.readSource(conversation.owner, projectId, conversation.id, tx);
      if (!current) throw new HarnessError("notFound", 404);
      const source = await this.sources.source(conversation.id, tx);
      const policy = await this.policies.policy(conversation.owner, projectId, tx);
      if (source.pausedAfterSeq !== undefined || !(source.write ?? policy.write))
        throw new HarnessError("conflict", 409);
      return { retried: await this.queue.retry(tx, conversation.id) };
    });
  }

  async contributions(conversation: MemoryConversation) {
    if (!conversation.projectId) return { entries: [], pending: 0, failed: 0 };
    const projectId = conversation.projectId;
    return this.metadata.transaction(async (tx) => {
      const current = await this.sources.readSource(conversation.owner, projectId, conversation.id, tx);
      if (!current) throw new HarnessError("notFound", 404);
      const source = await this.sources.source(conversation.id, tx);
      const policy = await this.policies.policy(conversation.owner, projectId, tx);
      const { pending, failed } = await this.queue.status(tx, {
        conversationId: conversation.id,
        generation: source.generation,
        sourceRevision: source.revision,
        policyRevision: policy.revision,
      });
      const entries = (await this.evidence.entries(conversation.owner, projectId, tx)).filter(
        (entry) => entry.state === "active" && entry.sources.some((item) => item.conversationId === conversation.id),
      );
      return { entries, pending, failed };
    });
  }
}
