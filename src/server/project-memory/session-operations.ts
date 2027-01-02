import type { MemorySourceConfiguration } from "../../shared/project-memory/contracts.js";
import { HarnessError } from "../../shared/harness/contracts.js";
import type { ConversationPrincipal, OwnedMemoryConversation } from "../conversation-history/memory.js";
import type { RecordStore } from "../storage-records/contracts.js";
import type { ProjectMemory } from "./service.js";
type SessionMemory = {
  sources: Pick<ProjectMemory["sources"], "requireScope" | "sessionPolicy" | "source">;
  policies: Pick<ProjectMemory["policies"], "policy">;
  sourceChanges: Pick<ProjectMemory["sourceChanges"], "configureSource" | "removalImpact">;
  organization: Pick<ProjectMemory["organization"], "backfills" | "contributions" | "retryFailed">;
  receipts: Pick<ProjectMemory["receipts"], "recalls">;
  wake(): void;
};

export function memorySessionOperations(memory: SessionMemory, metadata: RecordStore, owned: OwnedMemoryConversation) {
  return {
    async settings(principal: ConversationPrincipal, id: string, expectedProject?: string) {
      const conversation = await memory.sources.requireScope(await owned(principal, id, undefined, true));
      if (expectedProject !== undefined && conversation.projectId !== expectedProject)
        throw new HarnessError("notFound", 404);
      const policy = await memory.policies.policy(conversation.owner, conversation.projectId);
      const source = await memory.sources.source(conversation.id);
      return { policy, source: memory.sources.sessionPolicy(source) };
    },
    async configure(
      principal: ConversationPrincipal,
      id: string,
      input: MemorySourceConfiguration,
      expectedProject?: string,
    ) {
      const result = await metadata.transaction(async (tx) => {
        const conversation = await memory.sources.requireScope(await owned(principal, id, tx, input.revoke), tx);
        if (expectedProject !== undefined && conversation.projectId !== expectedProject)
          throw new HarnessError("notFound", 404);
        const updated = await memory.sourceChanges.configureSource(tx, conversation, input);
        if (input.backfillDays) {
          if (input.write !== true || input.revoke || input.paused !== undefined || updated.paused)
            throw new HarnessError("invalidInput");
          await memory.organization.backfills.start(
            { owner: conversation.owner, id: conversation.id, projectId: conversation.projectId },
            { days: input.backfillDays, requestId: crypto.randomUUID() },
            tx,
          );
        }
        return updated;
      });
      if (input.revoke || input.backfillDays) memory.wake();
      return result;
    },
    async removalImpact(principal: ConversationPrincipal, id: string) {
      const conversation = await memory.sources.requireScope(await owned(principal, id, undefined, true));
      return memory.sourceChanges.removalImpact(conversation);
    },
    async retry(principal: ConversationPrincipal, id: string) {
      const conversation = await memory.sources.requireScope(await owned(principal, id));
      const result = await memory.organization.retryFailed(conversation);
      if (result.retried) memory.wake();
      return result;
    },
    async backfill(
      principal: ConversationPrincipal,
      id: string,
      input?: Parameters<ProjectMemory["organization"]["backfills"]["start"]>[1],
    ) {
      const conversation = await memory.sources.requireScope(await owned(principal, id));
      if (!input) return memory.organization.backfills.view(conversation);
      const task = await memory.organization.backfills.start(conversation, input);
      if (task.state === "queued") memory.wake();
      return task;
    },
    async summary(principal: ConversationPrincipal, id: string) {
      const conversation = await memory.sources.requireScope(await owned(principal, id));
      const [policy, source, contributions, recalls, backfill] = await Promise.all([
        memory.policies.policy(conversation.owner, conversation.projectId),
        memory.sources.source(id),
        memory.organization.contributions(conversation),
        memory.receipts.recalls(conversation),
        memory.organization.backfills.view(conversation),
      ]);
      return {
        policy,
        source: memory.sources.sessionPolicy(source),
        contributed: contributions.entries.length,
        pending: contributions.pending,
        recalled: new Set(
          recalls.flatMap(({ status, references }) => (status === "sent" ? references.map(({ id }) => id) : [])),
        ).size,
        backfill,
      };
    },
    async details(principal: ConversationPrincipal, id: string) {
      const conversation = await memory.sources.requireScope(await owned(principal, id));
      const [recalls, contributions] = await Promise.all([
        memory.receipts.recalls(conversation),
        memory.organization.contributions(conversation),
      ]);
      return { recalls, contributions };
    },
  };
}
