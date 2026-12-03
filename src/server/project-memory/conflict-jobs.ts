import { memoryLanguageLabel } from "../../shared/project-memory/language.js";
import type { ConversationHistory } from "../conversation-history/ports.js";
import type { RecordStore, RecordTransaction } from "../storage-records/contracts.js";
import { decode } from "./storage/values.js";
import { MemoryConflicts } from "./conflict-worker.js";
import type { MemoryReader, ProjectMemoryEvidence } from "./evidence.js";
import type { ProjectMemoryIndexes } from "./indexes.js";
import { modelExcerpt, organizationEvidenceExcerpt, type ModelReviewPort } from "./model-review.js";
import type { MemoryPolicyStore } from "./policy-store.js";
import type { MemoryArchiveAuthorize } from "./portability.js";
import { entryId, namespace, policyKind, type MemoryConversation, type MemoryEvidence } from "./records.js";
import type { MemorySourceAccess } from "./source-access.js";
import { appendMemoryVersions } from "./timeline.js";

/** Finds and reconciles disputed memory versions independently of retrieval. */
export class MemoryConflictJobs {
  private readonly reader: MemoryReader;
  private readonly discoveries = new Map<string, Promise<void>>();
  private readonly worker: MemoryConflicts;
  private processing?: Promise<void>;

  constructor(
    private readonly metadata: RecordStore,
    private readonly history: ConversationHistory,
    private readonly evidence: ProjectMemoryEvidence,
    private readonly sources: MemorySourceAccess,
    private readonly policies: MemoryPolicyStore,
    private readonly indexes: ProjectMemoryIndexes,
    now: () => number,
    private readonly signal: AbortSignal,
    private readonly models?: ModelReviewPort,
    private readonly authorizeProject?: MemoryArchiveAuthorize,
  ) {
    this.reader = { get: (id) => metadata.read(id), list: (kind, owner) => metadata.list(kind, owner) };
    this.worker = new MemoryConflicts(
      metadata,
      now,
      async (work, reader) => {
        const { owner, projectId, entry } = work;
        await this.authorizeProject?.(owner, projectId, "contribute");
        const [policy, preferences] = await Promise.all([
          this.policies.policy(owner, projectId, reader),
          this.policies.effectiveLanguage(owner, projectId, reader),
        ]);
        const { groups } = await this.evidence.read(owner, projectId, reader, {
          select: ({ key, scope }) => entryId(key, scope) === entry,
        });
        return {
          group: groups.get(entry) ?? [],
          revision: `${policy.revision}:${preferences.revision}`,
          language: { tag: preferences.language, name: memoryLanguageLabel(preferences.language) },
          selection: policy.model.enabled ? policy.model.selection : null,
        };
      },
      async ({ owner }, selection, context, signal) => {
        if (
          !models?.resolveConflict ||
          !modelExcerpt(context.key) ||
          !modelExcerpt(context.scope) ||
          context.variants.some(({ value }) => !organizationEvidenceExcerpt(value))
        )
          return null;
        return models.resolveConflict(owner, selection, context, signal);
      },
      ({ owner, projectId }, row) => this.conflictEvidence(owner, projectId, row),
      async (tx, { owner, projectId, entry }) => {
        const { groups } = await this.evidence.read(owner, projectId, tx, {
          select: ({ key, scope }) => entryId(key, scope) === entry,
        });
        await this.indexes.dirty(tx, owner, projectId);
        await appendMemoryVersions(
          tx,
          namespace(owner, projectId),
          [entry],
          groups,
          now(),
          groups.has(entry) ? "learn" : "withdraw",
        );
      },
    );
  }

  start() {
    if (this.models?.resolveConflict) this.run(() => this.discoverExistingConflicts());
  }

  wake() {
    if (this.models?.resolveConflict) this.run(() => this.worker.process(this.signal));
  }

  private run(work: () => Promise<unknown>) {
    this.processing ??= work()
      .catch(() => {})
      .then(() => {
        this.processing = undefined;
      });
  }

  async close() {
    await Promise.all([this.processing, ...this.discoveries.values()]);
  }

  private async conflictEvidence(owner: string, projectId: string, row: MemoryEvidence) {
    if (!row.conversationId) return undefined;
    const source = await this.sources.readSource(owner, projectId, row.conversationId, this.reader);
    if (!source || (await this.sources.source(source.id)).generation !== row.generation) return undefined;
    await this.sources.authorize(source);
    const message = await this.history.messageAt(owner, source.id, source.historyBytes, row);
    return message?.role === "user" ? organizationEvidenceExcerpt(message.text)?.slice(0, 360) : undefined;
  }

  discover(owner: string, projectId: string) {
    const bucket = namespace(owner, projectId);
    if (this.signal.aborted || !this.models?.resolveConflict || this.discoveries.has(bucket)) return;
    const work = this.metadata
      .transaction(async (tx) => {
        const { groups } = await this.evidence.read(owner, projectId, tx);
        await this.enqueue(tx, owner, projectId, groups);
      })
      .catch(() => {
        this.discoveries.delete(bucket);
      });
    this.discoveries.set(bucket, work);
    return work;
  }

  private async discoverExistingConflicts() {
    const sources = (
      await Promise.all([
        this.metadata.list(policyKind),
        this.metadata.list("conversation"),
        this.metadata.list("memory-native-source"),
      ])
    ).flat();
    for (const record of sources) {
      if (this.signal.aborted) return;
      const source = decode<{ owner?: string; projectId?: string }>(record);
      if (source && record.kind === policyKind && source.owner && source.projectId) {
        await this.discover(source.owner, source.projectId);
      } else if (source?.owner && record.kind !== policyKind) {
        const scoped = await this.sources.scope(decode<MemoryConversation>(record)!).catch(() => null);
        if (scoped) await this.discover(scoped.owner, scoped.projectId);
      }
    }
  }

  async enqueue(
    tx: RecordTransaction,
    owner: string,
    projectId: string,
    groups: ReadonlyMap<string, MemoryEvidence[]>,
    affected?: ReadonlySet<string>,
  ) {
    if (!this.models?.resolveConflict) return;
    for (const [entry, group] of groups)
      if (!affected || affected.has(entry)) await this.worker.detect(tx, { owner, projectId, entry }, group);
  }
}
