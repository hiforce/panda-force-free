import { HarnessError } from "../../shared/harness/contracts.js";
import type { MemoryModelReview } from "../../shared/project-memory/contracts.js";
import type { ConversationHistory } from "../conversation-history/ports.js";
import type { RecordStore, RecordTransaction } from "../storage-records/contracts.js";
import { decode } from "./storage/values.js";
import { MemoryBackfills, organizationPageSize } from "./backfill.js";
import type { MemoryEvidenceWriter } from "./evidence-writer.js";
import type { MemoryReader as Reader, ProjectMemoryEvidence } from "./evidence.js";
import type { ModelReviewPort } from "./model-review.js";
import { modelReviewKind } from "./model-worker.js";
import { MemoryOrganizations, memoryOrganizationLookbackMs, organizeHistoryPage } from "./organization-worker.js";
import { projectMemories } from "./projection.js";
import { namespace, type MemoryConversation } from "./records.js";
import { organizedMemoryLinks } from "./relations.js";
import type { ScopedConversation } from "./source-access.js";
import type { MemoryOrganizationSource } from "./organization-source.js";
import type { MemorySourceChanges } from "./source-changes.js";

/** Runs authored-message organization and explicit backfills under the same source boundary. */
export class MemoryOrganizationJobs {
  readonly queue: MemoryOrganizations;
  readonly backfills: MemoryBackfills;
  private readonly reader: Reader;
  private processing?: Promise<void>;
  private backfillProcessing?: Promise<void>;

  constructor(
    private readonly metadata: RecordStore,
    history: ConversationHistory,
    private readonly source: MemoryOrganizationSource,
    private readonly evidence: ProjectMemoryEvidence,
    writer: Pick<MemoryEvidenceWriter, "recordClaims">,
    private readonly sourceChanges: Pick<MemorySourceChanges, "cleanWithdrawn">,
    private readonly now: () => number,
    private readonly signal: AbortSignal,
    private readonly models?: ModelReviewPort,
  ) {
    this.reader = { get: (id) => metadata.read(id), list: (kind, owner) => metadata.list(kind, owner) };
    this.backfills = new MemoryBackfills(
      metadata,
      history,
      now,
      (destination, reader) => this.source.backfillScope(destination, reader),
      (tx, destination, turns) => writer.recordClaims(tx, destination, turns),
      async (input) =>
        organizeHistoryPage({
          assistantSummaries: await this.source.allowSummaries(input, this.reader),
          ...input,
          history,
          reader: this.reader,
          models,
          entries: () => this.organizerEntries(input.owner, input.projectId),
          preferences: () => this.source.preferences(input.owner, input.projectId),
          captureImage: this.source.preview(input, this.reader),
        }),
    );
    this.queue = new MemoryOrganizations(
      metadata,
      now,
      (work, reader) => this.source.organizationScope(work, reader),
      async (work, selection, signal) => {
        const page = await history.scanUserMessages(
          work.owner,
          work.conversationId,
          work.throughBytes,
          work.fromBytes,
          organizationPageSize(work.attempts),
        );
        const turns = await organizeHistoryPage({
          ...work,
          assistantSummaries: await this.source.allowSummaries(work, this.reader),
          selection,
          nextBytes: page.nextBytes,
          items: page.messages.filter(({ message }) => message.createdAt >= now() - memoryOrganizationLookbackMs),
          signal,
          eligible: async () => !!(await this.source.organizationScope(work, this.reader)),
          history,
          models,
          reader: this.reader,
          entries: () => this.organizerEntries(work.owner, work.projectId),
          preferences: () => this.source.preferences(work.owner, work.projectId),
          captureImage: this.source.preview(work, this.reader),
        });
        return { nextBytes: page.nextBytes, turns };
      },
      (tx, work, turns) => writer.recordClaims(tx, work, turns),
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

  organizationBoundary(tx: RecordTransaction, conversation: ScopedConversation, seq: number) {
    return this.source.organizationBoundary(tx, conversation, seq);
  }

  async registeredBackfill(
    owner: string,
    projectId: string,
    id: string,
    request?: { days: 7 | 30; requestId: unknown },
  ) {
    const conversation = await this.source.registered(
      owner,
      projectId,
      id,
      this.reader,
      request ? "contribute" : "read",
    );
    if (!request) return this.backfills.view(conversation);
    const task = await this.backfills.start(conversation, request);
    if (task.state === "queued") this.wake();
    return task;
  }

  async processPending() {
    await this.sourceChanges.cleanWithdrawn();
    if (this.models?.organize) await this.queue.processNext(this.signal);
  }

  modelReviews(owner: string, projectId: string) {
    return this.metadata.transaction(async (tx) => {
      const reviews: MemoryModelReview[] = [];
      const rows = await tx.list(modelReviewKind, namespace(owner, projectId), { limit: 32 });
      for (const row of rows) {
        if (row.updatedAt <= this.now()) continue;
        const { generation, ...review } = decode<MemoryModelReview & { generation: number }>(row)!;
        if (await this.source.reviewVisible(owner, projectId, review.conversationId, generation, tx))
          reviews.push(review);
      }
      return reviews;
    });
  }

  private organizerEntries(owner: string, projectId: string) {
    return this.metadata.transaction(async (tx) => {
      const { groups } = await this.evidence.read(owner, projectId, tx);
      const entries = projectMemories(groups)
        .sort((a, b) => (b.recordedAt ?? 0) - (a.recordedAt ?? 0))
        .slice(0, 160);
      const active = new Map(entries.filter(({ state }) => state === "active").map((item) => [item.id, item]));
      const links = organizedMemoryLinks(active, groups);
      return entries.map(({ id, key, scope, title, value, version, event, recordedAt, annotations }) => ({
        ...(annotations?.path.length ? { path: annotations.path } : {}),
        recordedAt,
        assistantOnly: groups.get(id)?.every((row) => row.sourceRole === "assistant"),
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
      const { source, policy } = await this.source.visibleState(conversation.owner, projectId, conversation.id, tx);
      if (source.pausedAfterSeq !== undefined || !(source.write ?? policy.write))
        throw new HarnessError("conflict", 409);
      return { retried: await this.queue.retry(tx, conversation.id) };
    });
  }

  async contributions(conversation: MemoryConversation) {
    if (!conversation.projectId) return { entries: [], pending: 0, failed: 0 };
    const projectId = conversation.projectId;
    return this.metadata.transaction(async (tx) => {
      const { source, policy } = await this.source.visibleState(conversation.owner, projectId, conversation.id, tx);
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
