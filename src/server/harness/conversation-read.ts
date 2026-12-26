import { withHarnessOutputReferences } from "./output-references.js";
import {
  HarnessError,
  type HarnessConversationSnapshot,
  type HarnessHistoryEvent,
  type HarnessMessage,
  type HarnessPermission,
  type HarnessRun,
} from "../../shared/harness/contracts.js";
import { active, runKey, type Execution, type HarnessConversationOptions } from "./conversation-state.js";
import { conversationView, type HarnessConversationStore } from "./conversation-store.js";
import { canSteerHarnessTurn } from "./permission-steering.js";
import { decode } from "./records.js";
import type { HarnessPrincipal } from "./registry.js";
import { finishHarnessTurn } from "./turn-completion.js";

export interface HarnessSnapshotPage {
  beforeBytes?: number;
  sourceCursor?: string;
  beforeSeq?: number;
}

export function projectHarnessHistory(
  events: readonly HarnessHistoryEvent[],
  partial = false,
  lastRun?: Pick<HarnessRun, "assistantMessageId" | "id" | "runtimeId" | "model" | "createdAt"> | null,
): HarnessMessage[] {
  const messages = new Map<string, HarnessMessage>();
  for (const event of events) {
    if (event.type === "message")
      messages.set(event.message.id, { ...event.message, attachments: [...event.message.attachments] });
    else {
      let message = messages.get(event.messageId);
      if (!message && partial) {
        const latestAssistant = event.messageId === lastRun?.assistantMessageId;
        // A clipped tool status is not the run's assistant terminal result.
        const role =
          latestAssistant ||
          (event.type === "status" && event.messageRole === "assistant") ||
          (!event.activity && event.type === "text")
            ? "assistant"
            : "tool";
        message = {
          id: event.messageId,
          seq: event.seq,
          role,
          ...(event.activity ? { activity: event.activity } : {}),
          runtimeId: latestAssistant ? lastRun!.runtimeId : (event.runtimeId ?? "earlier"),
          model: latestAssistant ? lastRun!.model : null,
          text: "",
          attachments: [],
          runId: latestAssistant ? lastRun!.id : (event.runId ?? `earlier:${event.messageId}`),
          status: "complete",
          createdAt: latestAssistant ? lastRun!.createdAt : 0,
        };
        messages.set(event.messageId, message);
      }
      if (!message) throw new HarnessError("historyCorrupt", 503);
      if (event.type === "text") {
        if (message.role === "assistant") {
          if (event.replyPart && message.replyPart !== event.replyPart) {
            if (message.text) {
              // Keep the run receipt on the final answer and give earlier public messages stable timeline IDs.
              const id = message.replyPart ?? message.id + ":initial";
              messages.set(id, {
                ...message,
                id,
                seq: message.replySeq ?? message.seq,
                role: "tool",
                activity: { kind: "commentary" },
                status: "complete",
                attachments: [],
                replyPart: undefined,
              });
              message.text = "";
            }
            message.replyPart = event.replyPart;
          }
          if (!message.text) message.replySeq = event.seq;
        }
        message.text += event.text;
      } else {
        message.status = event.status;
        message.error = event.error;
        if (event.activity) message.activity = event.activity;
      }
    }
  }
  return [...messages.values()];
}

export async function readHarnessSnapshot(
  options: Pick<HarnessConversationOptions, "metadata" | "history" | "registry" | "sourcePage" | "memory">,
  records: Pick<HarnessConversationStore, "owned" | "now" | "write" | "epoch">,
  principal: HarnessPrincipal,
  id: string,
  page: HarnessSnapshotPage,
  live: { executionFor(id: string): Execution | undefined; stopped(): boolean },
): Promise<HarnessConversationSnapshot & { permissions: HarnessPermission[] }> {
  let conversation = await records.owned(principal, id);
  if (conversation.activeRunId) {
    const run = decode<HarnessRun>(await options.metadata.read(runKey(conversation.activeRunId)));
    if (run && active(run) && run.leaseUntil < records.now()) {
      await finishHarnessTurn(options, records, run, "uncertain", "deliveryUncertain", { expired: true });
      conversation = await records.owned(principal, id);
    }
  }
  const lastId = conversation.activeRunId || conversation.lastRunId;
  const lastRun = lastId ? decode<HarnessRun>(await options.metadata.read(runKey(lastId))) : null;
  const window = await options.history.window(principal.owner, id, conversation.historyBytes, {
    beforeBytes: page.beforeBytes,
  });
  let messages = projectHarnessHistory(window.events, window.truncated, lastRun);
  let nextCursor = window.truncated
    ? String(window.startBytes)
    : conversation.source
      ? `source:${Buffer.from(JSON.stringify({ cursor: conversation.source.cursor, beforeSeq: 1 })).toString("base64url")}`
      : null;
  if (page.sourceCursor) {
    if (!conversation.source || !options.sourcePage || !Number.isSafeInteger(page.beforeSeq) || page.beforeSeq! > 1)
      throw new HarnessError("invalidInput");
    const source = await options.sourcePage(principal, conversation.source.threadId, page.sourceCursor);
    const start = page.beforeSeq! - source.history.length;
    messages = source.history.map((message, index) => ({
      ...message,
      id: message.id ?? `source:${start + index}`,
      runId: message.runId ?? `source:${start + index}`,
      runtimeId: "import",
      model: null,
      seq: start + index,
      attachments: [],
      status: "complete",
      createdAt: message.createdAt ?? 0,
    }));
    nextCursor = source.cursor
      ? `source:${Buffer.from(JSON.stringify({ cursor: source.cursor, beforeSeq: start })).toString("base64url")}`
      : null;
  }
  if (!page.sourceCursor) messages = withHarnessOutputReferences(messages, conversation.cwd, conversation.id, lastRun);
  const catalog = await options.registry.catalog(principal);
  const execution = live.executionFor(id);
  const { permissions, tokenUsage } = conversation;
  return {
    conversation: conversationView(conversation),
    messages,
    ...(execution && execution.run.id === conversation.activeRunId && canSteerHarnessTurn(execution, live.stopped)
      ? { canSteer: true }
      : {}),
    run: lastRun
      ? {
          id: lastRun.id,
          status: lastRun.status,
          runtimeId: lastRun.runtimeId,
          model: lastRun.model,
          effort: lastRun.effort,
          thinking: lastRun.thinking,
          error: lastRun.error,
          createdAt: lastRun.createdAt,
          updatedAt: lastRun.updatedAt,
        }
      : null,
    runtime: catalog.runtimes.find((runtime) => runtime.id === conversation.runtimeId) ?? null,
    ...(tokenUsage ? { tokenUsage } : {}),
    cursor: String(conversation.revision),
    history: { beforeBytes: window.startBytes, hasEarlier: !!nextCursor, nextCursor },
    permissions,
  };
}
