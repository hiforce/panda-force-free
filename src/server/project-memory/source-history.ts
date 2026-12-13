import { HarnessError } from "../../shared/harness/contracts.js";
import { visibleHarnessText } from "../../shared/harness/text.js";
import type { MemorySourceLocation } from "../../shared/project-memory/contracts.js";
import type { ConversationHistory } from "../conversation-history/ports.js";
import type { RecordStore, RecordTransaction } from "../storage-records/contracts.js";
import { decode } from "./storage/values.js";
import type { ProjectMemoryEvidence } from "./evidence.js";
import { describeMemory } from "./projection.js";
import { entryId, evidenceKind, namespace, type MemoryEvidence } from "./records.js";
import type { MemorySourceAccess } from "./source-access.js";
import { readMemoryDetail } from "./timeline.js";

export class MemorySourceHistory {
  constructor(
    private readonly metadata: Pick<RecordStore, "transaction">,
    private readonly history: Pick<ConversationHistory, "messageAt">,
    private readonly sources: Pick<MemorySourceAccess, "readSource" | "retainedSource" | "source" | "authorize">,
    private readonly evidence: ProjectMemoryEvidence,
  ) {}

  async sourceLocation(
    owner: string,
    projectId: string,
    conversationId: string,
    messageId: string,
  ): Promise<MemorySourceLocation> {
    const locate = async (tx: RecordTransaction) => {
      const source =
        (await this.sources.readSource(owner, projectId, conversationId, tx)) ??
        (await this.sources.retainedSource(owner, projectId, conversationId, tx));
      if (!source) return null;
      const generation = (await this.sources.source(conversationId, tx)).generation;
      const evidence = await tx.list(evidenceKind, namespace(owner, projectId));
      const matches = evidence
        .map((row) => decode<MemoryEvidence>(row)!)
        .filter(
          (item) =>
            item.conversationId === conversationId && item.messageId === messageId && item.generation === generation,
        );
      const item = matches.find(({ preview }) => !!preview) ?? matches[0];
      const previews = matches.flatMap(({ preview }) => (preview ? [preview] : [])).slice(0, 2);
      return item ? { source, item, previews } : null;
    };
    const evidence = await this.metadata.transaction(locate);
    if (!evidence) throw new HarnessError("notFound", 404);
    await this.sources.authorize(evidence.source);
    if (evidence.source.archivedAt != null || evidence.item.sourceRole === "assistant") {
      const current = await this.metadata.transaction(locate);
      if (
        !current ||
        current.item.id !== evidence.item.id ||
        current.item.generation !== evidence.item.generation ||
        (current.source.archivedAt == null && current.item.sourceRole !== "assistant")
      )
        throw new HarnessError("notFound", 404);
      await this.sources.authorize(current.source);
      return {
        title: current.source.title ?? null,
        ...(current.source.archivedAt != null ? { retained: true as const } : {}),
        ...(current.source.archivedAt == null && current.source.nativeId
          ? { nativeConversationId: current.source.nativeId }
          : {}),
        ...(current.previews.length ? { previews: current.previews } : {}),
        message: {
          id: messageId,
          text:
            (current.item.sourceRole === "assistant" ? "[AI] " : "") + (current.item.sourceQuote ?? current.item.value),
          createdAt: current.item.recordedAt,
          sequence: current.item.sourceSequence ?? 0,
        },
      };
    }
    const message = await this.history.messageAt(owner, conversationId, evidence.source.historyBytes, {
      messageId,
      recordedAt: evidence.item.recordedAt,
      throughBytes: evidence.item.throughBytes,
    });
    if (!message || message.role !== "user") throw new HarnessError("notFound", 404);

    const current = await this.metadata.transaction(locate);
    if (!current || current.item.generation !== evidence.item.generation || current.source.archivedAt != null)
      throw new HarnessError("notFound", 404);
    await this.sources.authorize(current.source);
    return {
      title: current.source.title ?? null,
      ...(current.source.nativeId ? { nativeConversationId: current.source.nativeId } : {}),
      ...(current.previews.length ? { previews: current.previews } : {}),
      message: {
        id: message.id,
        text: visibleHarnessText(message.text),
        createdAt: message.createdAt,
        sequence: message.seq,
      },
    };
  }

  async sourceMessage(owner: string, projectId: string, conversationId: string, messageId: string) {
    const { message } = await this.sourceLocation(owner, projectId, conversationId, messageId);
    return { text: message.text };
  }

  async detail(owner: string, projectId: string, id: string, before?: number) {
    return this.metadata.transaction(async (tx) => {
      const {
        evidence: visible,
        groups,
        dismissed,
      } = await this.evidence.read(owner, projectId, tx, {
        select: ({ key, scope }) => entryId(key, scope) === id,
        includeEpisodes: true,
      });
      const current = groups.get(id) ?? [];
      if (!visible.length || dismissed.has(id) || (current.length && describeMemory(id, current).state === "conflict"))
        throw new HarnessError("notFound", 404);
      const detail = await readMemoryDetail(
        tx,
        namespace(owner, projectId),
        id,
        current,
        new Map(visible.map((row) => [row.id, row])),
        before,
      );
      if (!detail.current && !detail.versions.length && detail.next === null) throw new HarnessError("notFound", 404);
      return {
        ...detail,
        versions: detail.versions.filter(({ reason, entry }) => reason !== "conflict" && entry?.state !== "conflict"),
      };
    });
  }
}
