import { errorCode, errorStatus } from "../../shared/errors.js";
import { HarnessError, type HarnessAttachment } from "../../shared/harness/contracts.js";
import type { MemoryImagePreview } from "../../shared/project-memory/contracts.js";
import type { RecordTransaction } from "../storage-records/contracts.js";
import type { MemoryReader as Reader } from "./evidence.js";
import type { ModelReviewPort } from "./model-review.js";
import type { MemoryOrganizationBoundary } from "./organization-worker.js";
import type { MemoryPolicyStore } from "./policy-store.js";
import { automaticMemoryAllowed, type MemorySourceAccess, type ScopedConversation } from "./source-access.js";

export type CaptureMemoryImage = (
  cwd: string,
  attachment: HarnessAttachment,
) => Promise<MemoryImagePreview | undefined>;

/** Rechecks source ownership, generation and write policy at each organization boundary. */
export class MemoryOrganizationSource {
  constructor(
    private readonly sources: MemorySourceAccess,
    private readonly policies: MemoryPolicyStore,
    private readonly models?: Pick<ModelReviewPort, "organize">,
    private readonly captureImage?: CaptureMemoryImage,
  ) {}

  async organizationBoundary(
    tx: RecordTransaction,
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

  async organizationScope(work: MemoryOrganizationBoundary & { throughBytes: number; seq: number }, reader: Reader) {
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

  preview(input: { owner: string; projectId: string; conversationId: string }, reader: Reader) {
    const capture = this.captureImage;
    if (!capture) return;
    return async (attachment: HarnessAttachment) => {
      const source = await this.sources.readSource(input.owner, input.projectId, input.conversationId, reader);
      if (!source) return;
      await this.sources.authorize(source, "contribute");
      return capture(source.cwd, attachment);
    };
  }

  async allowSummaries(work: { owner: string; projectId: string; policyRevision: number }, reader: Reader) {
    const policy = await this.policies.policy(work.owner, work.projectId, reader);
    return policy.revision === work.policyRevision && policy.assistantSummaries === true;
  }

  preferences(owner: string, projectId: string) {
    return this.policies.effectiveLanguage(owner, projectId);
  }

  async registered(owner: string, projectId: string, id: string, reader: Reader, access: "read" | "contribute") {
    const source = await this.sources.readSource(owner, projectId, id, reader);
    if (!source) throw new HarnessError("notFound", 404);
    await this.sources.authorize(source, access);
    return source;
  }

  async visibleState(owner: string, projectId: string, id: string, reader: Reader) {
    const current = await this.sources.readSource(owner, projectId, id, reader);
    if (!current) throw new HarnessError("notFound", 404);
    const source = await this.sources.source(id, reader);
    const policy = await this.policies.policy(owner, projectId, reader);
    return { source, policy };
  }

  async reviewVisible(owner: string, projectId: string, id: string, generation: number, reader: Reader) {
    const source = await this.sources.readSource(owner, projectId, id, reader);
    if (!source || (await this.sources.source(source.id, reader)).generation !== generation) return false;
    try {
      await this.sources.authorize(source);
      return true;
    } catch {
      return false;
    }
  }

  async backfillScope(destination: { owner: string; projectId: string; id: string }, reader: Reader) {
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
}
