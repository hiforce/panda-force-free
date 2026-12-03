import type { MemoryConversationScope } from "../conversation-history/memory.js";
import { HarnessError } from "../../shared/harness/contracts.js";
import type { RecordStore, RecordTransaction } from "../storage-records/contracts.js";
import { decode, save } from "./storage/values.js";
import type { ProjectSessionMembership } from "../conversation-history/session-membership.js";
import type { MemoryReader } from "./evidence.js";
import type { MemoryPolicyStore } from "./policy-store.js";
import {
  conversationKey,
  defaultSource,
  evidenceKind,
  namespace,
  nativeMemoryKey,
  sourceKey,
  type MemoryConversation,
  type MemoryEvidence,
  type SourcePolicy,
} from "./records.js";

export type ScopedConversation = MemoryConversationScope;
export type AuthorizeMemoryConversation = (
  conversation: MemoryConversation,
  access?: "read" | "contribute",
) => Promise<void>;

const retainedSourceKey = (id: string) => "memory-retained-source:" + id;
export const automaticMemoryAllowed = (source: SourcePolicy, seq: number) =>
  source.pausedAfterSeq === undefined && seq > (source.pausedRanges?.at(-1)?.throughSeq ?? -1);

/** Resolves current project membership and the evidence generation a source can contribute. */
export class MemorySourceAccess {
  private readonly reader: MemoryReader;

  constructor(
    metadata: Pick<RecordStore, "read" | "list">,
    private readonly policies: Pick<MemoryPolicyStore, "policy">,
    readonly authorize: AuthorizeMemoryConversation,
    private readonly pathAllowed: (cwd: string) => boolean,
    private readonly assignment?: (id: string) => Promise<ProjectSessionMembership | null>,
    private readonly legacyMembership?: (id: string) => Promise<ProjectSessionMembership | null>,
  ) {
    this.reader = { get: (id) => metadata.read(id), list: (kind, owner) => metadata.list(kind, owner) };
  }

  async permittedRecall(conversation: MemoryConversation, reader: MemoryReader) {
    const scoped = await this.recallScope(conversation);
    if (!scoped || !(await this.recallAllowed(scoped, scoped.projectId, reader))) return null;
    await this.authorize(scoped);
    return scoped;
  }

  async generation(owner: string, project: string, id: string, reader: MemoryReader) {
    const source =
      (await this.readSource(owner, project, id, reader)) ?? (await this.retainedSource(owner, project, id, reader));
    return source ? (await this.source(id, reader)).generation : null;
  }

  source(id: string, reader = this.reader) {
    return reader.get(sourceKey(id)).then((record) => decode<SourcePolicy>(record) ?? defaultSource);
  }

  async scope(conversation: MemoryConversation): Promise<ScopedConversation | null> {
    return conversation.memoryPrivate ? null : this.recallScope(conversation);
  }

  async recallScope(conversation: MemoryConversation): Promise<ScopedConversation | null> {
    const membership = conversation.nativeId
      ? await this.legacyMembership?.(conversation.nativeId)
      : this.assignment
        ? await this.assignment(conversation.id)
        : { projectId: conversation.projectId, checkpoint: null };
    if (!membership?.projectId || membership.projectId === "personal") return null;
    if (conversation.nativeId && membership.projectId !== conversation.projectId) return null;
    const checkpoint = conversation.nativeId ? { throughBytes: 0, throughSeq: 0 } : membership.checkpoint;
    return { ...conversation, projectId: membership.projectId, checkpoint };
  }

  async acceptsTurn(id: string, seq: number, reader = this.reader) {
    return automaticMemoryAllowed(await this.source(id, reader), seq);
  }

  async requireScope(conversation: MemoryConversation, reader = this.reader) {
    const scoped =
      conversation.archivedAt != null && conversation.projectId
        ? await this.retainedSource(conversation.owner, conversation.projectId, conversation.id, reader)
        : await this.scope(conversation);
    if (!scoped) throw new HarnessError("notFound", 404);
    await this.authorize(scoped);
    return scoped;
  }

  sessionPolicy({ revision, write, recall, generation, pausedAfterSeq }: SourcePolicy) {
    return { revision, write, recall, generation, paused: pausedAfterSeq !== undefined };
  }

  async storedSource(id: string, reader: MemoryReader) {
    return decode<MemoryConversation>(
      (await reader.get(conversationKey(id))) ?? (await reader.get(nativeMemoryKey(id))),
    );
  }

  async readSource(owner: string, projectId: string, id: string, reader: MemoryReader) {
    const conversation = await this.storedSource(id, reader);
    if (conversation?.owner !== owner || conversation.archivedAt != null || !this.pathAllowed(conversation.cwd))
      return null;
    const current = await this.scope(conversation);
    return current?.projectId === projectId ? current : null;
  }

  async retainSourceOnDelete(tx: RecordTransaction, conversation: MemoryConversation) {
    const scope = await this.scope(conversation);
    if (!scope) return;
    const bucket = namespace(scope.owner, scope.projectId);
    const generation = (await this.source(scope.id, tx)).generation;
    const hasEvidence = (await tx.list(evidenceKind, bucket)).some((row) => {
      const value = decode<MemoryEvidence>(row);
      return value?.conversationId === scope.id && value.generation === generation;
    });
    if (hasEvidence)
      await save(tx, retainedSourceKey(scope.id), "project-memory-retained-source", bucket, {
        owner: scope.owner,
        projectId: scope.projectId,
      });
  }

  async retainedSource(
    owner: string,
    projectId: string,
    id: string,
    reader: MemoryReader,
  ): Promise<ScopedConversation | null> {
    const marker = decode<{ owner: string; projectId: string }>(await reader.get(retainedSourceKey(id)));
    if (marker?.owner !== owner || marker.projectId !== projectId) return null;
    const conversation = decode<MemoryConversation>(await reader.get(conversationKey(id)));
    if (!conversation || conversation.archivedAt == null || conversation.memoryPrivate || conversation.owner !== owner)
      return null;
    return { ...conversation, projectId, checkpoint: null };
  }

  async validLegacy(projectId: string, legacy: { id: string; cwd: string }) {
    return this.pathAllowed(legacy.cwd) && (await this.legacyMembership?.(legacy.id))?.projectId === projectId;
  }

  async recallAllowed(conversation: MemoryConversation, projectId: string, reader: MemoryReader) {
    const { recall, pausedAfterSeq } = await this.source(conversation.id, reader);
    return (
      pausedAfterSeq === undefined &&
      (recall ?? (await this.policies.policy(conversation.owner, projectId, reader)).recall)
    );
  }
}
