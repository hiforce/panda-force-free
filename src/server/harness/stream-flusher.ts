import { randomUUID } from "node:crypto";
import { runKey, type Execution } from "./conversation-state.js";
import type { HarnessConversationStore } from "./conversation-store.js";
import type { HarnessMetadata, HarnessAgentEvent } from "./ports.js";
import { recordHarnessProgress, type HarnessProgressEvent } from "./progress-history.js";
import { save } from "./records.js";

/** Serialize text batches and keep progress, permissions, and tools in the committed turn. */
export class HarnessTurnStream {
  constructor(
    private readonly metadata: HarnessMetadata,
    private readonly records: Pick<HarnessConversationStore, "fenced" | "write" | "now">,
  ) {}
  private async progress(execution: Execution, event: HarnessProgressEvent) {
    await this.flush(execution);
    await this.metadata.transaction(async (tx) => {
      const { current, conversation } = await this.records.fenced(tx, execution.run);
      const progress = recordHarnessProgress(
        current,
        event,
        execution.tools.get(event.id),
        conversation.lastSeq,
        this.records.now(),
      );
      if (!progress) return;
      current.status = "running";
      current.thinking = false;
      conversation.lastSeq = progress.lastSeq;
      await this.records.write(tx, conversation, progress.events);
      await save(tx, runKey(current.id), "run", current.owner, current);
      execution.tools.set(event.id, progress.entry);
      execution.thinking = false;
    });
  }
  async event(execution: Execution, event: HarnessAgentEvent) {
    if (event.type === "progress") return this.progress(execution, event);
    if (event.type === "activity") {
      if (execution.thinking && !execution.pending) return;
      await this.flush(execution);
      await this.metadata.transaction(async (tx) => {
        const { current, conversation } = await this.records.fenced(tx, execution.run);
        current.thinking = true;
        current.status = "running";
        await save(tx, runKey(current.id), "run", current.owner, current);
        await this.records.write(tx, conversation);
      });
      execution.thinking = true;
      return;
    }
    if (event.type === "text") {
      if (!event.text) return;
      // Preserve contiguous provider message boundaries across timer and byte-based flushes.
      if (event.messageId && execution.replyPart?.key !== event.messageId) {
        await this.flush(execution);
        execution.replyPart = { key: event.messageId, id: randomUUID() };
      }
      execution.pending += event.text;
      if (Buffer.byteLength(execution.pending) >= 16384) await this.flush(execution);
      else if (!execution.timer)
        execution.timer = setTimeout(() => {
          execution.timer = null;
          void this.flush(execution).catch(() => {
            execution.cancelled = true;
            void execution.agent?.close();
          });
        }, 100);
      return;
    }
    if (event.type === "permission") {
      const publicId = randomUUID();
      execution.permissions.set(publicId, event.id);
      await this.metadata.transaction(async (tx) => {
        const { current, conversation } = await this.records.fenced(tx, execution.run);
        if (current.thinking) {
          current.thinking = false;
          await save(tx, runKey(current.id), "run", current.owner, current);
        }
        conversation.permissions.push({ id: publicId, title: event.title, options: event.options });
        await this.records.write(tx, conversation);
      });
      execution.thinking = false;
    } else if (event.type === "tool") {
      if (execution.tools.get(event.id)?.status === event.status) return;
      await this.flush(execution);
      await this.metadata.transaction(async (tx) => {
        const { current, conversation } = await this.records.fenced(tx, execution.run);
        if (current.thinking) {
          current.thinking = false;
          await save(tx, runKey(current.id), "run", current.owner, current);
        }
        const seq = ++conversation.lastSeq;
        const previous = execution.tools.get(event.id);
        if (previous) {
          await this.records.write(tx, conversation, [
            { type: "status", seq, messageId: previous.id, status: event.status, messageRole: "tool" },
          ]);
          previous.status = event.status;
          return;
        }
        const tool = { id: randomUUID(), status: event.status };
        execution.tools.set(event.id, tool);
        await this.records.write(tx, conversation, [
          {
            type: "message",
            seq,
            message: {
              id: tool.id,
              seq,
              runId: execution.run.id,
              runtimeId: execution.run.runtimeId,
              model: execution.run.model,
              role: "tool",
              ...(event.toolKind ? { toolKind: event.toolKind } : {}),
              text: event.name + (event.text ? `\n${event.text}` : ""),
              attachments: [],
              status: event.status === "running" ? "running" : event.status,
              createdAt: this.records.now(),
            },
          },
        ]);
      });
      execution.thinking = false;
    }
  }
  flush(execution: Execution) {
    const body = execution.pending;
    const replyPart = execution.replyPart?.id;
    execution.pending = "";
    if (!body) return execution.flush;
    execution.thinking = false;
    execution.flush = execution.flush.then(() =>
      this.metadata.transaction(async (tx) => {
        const { current, conversation } = await this.records.fenced(tx, execution.run);
        current.status = "running";
        if (current.thinking) current.thinking = false;
        await save(tx, runKey(current.id), "run", current.owner, current);
        await this.records.write(tx, conversation, [
          {
            type: "text",
            seq: ++conversation.lastSeq,
            messageId: current.assistantMessageId,
            text: body,
            ...(replyPart ? { replyPart } : {}),
          },
        ]);
      }),
    );
    return execution.flush;
  }
}
