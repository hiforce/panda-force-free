import type { Conversation, EngineItem, EngineTurn } from "../engine/types.js";
import type { HarnessConversationSnapshot, HarnessConversation, HarnessMessage } from "./contracts.js";
import { harnessConversationId } from "../engine/session-reference.js";
export function harnessSummary(conversation: Omit<HarnessConversation, "owner" | "historyBytes">): Conversation {
  return {
    id: harnessConversationId(conversation.id),
    name: conversation.title,
    cwd: conversation.cwd,
    createdAt: conversation.createdAt / 1000,
    updatedAt: conversation.updatedAt / 1000,
    status: { type: conversation.activeRunId ? "active" : "idle" },
    canAcceptDirectInput: true,
    ...(conversation.memoryPrivate ? { memoryPrivate: true } : {}),
    turns: [],
  };
}
function activityItem(message: HarnessMessage): EngineItem {
  const activity = message.activity!;
  const status = message.status === "running" ? "inProgress" : message.status === "complete" ? "completed" : "failed";
  const item = { id: message.id, historyOrder: message.seq, status };
  switch (activity.kind) {
    case "reasoning":
      return { ...item, type: "reasoning", summary: message.text };
    case "commentary":
      return {
        ...item,
        type: "agentMessage",
        phase: "commentary",
        text: message.text,
        model: message.model ?? undefined,
      };
    case "command":
      return {
        ...item,
        type: "commandExecution",
        command: activity.command,
        aggregatedOutput: message.text,
        exitCode: activity.exitCode,
      };
    case "files":
      return { ...item, type: "fileChange", changes: activity.paths.map((path) => ({ path })) };
    case "tool":
      return { ...item, type: "mcpToolCall", tool: activity.name, server: activity.server };
  }
}
/** Compatibility is confined to the shared browser presentation boundary, not native engine adapters. */
export function harnessPresentation(
  snapshot: HarnessConversationSnapshot,
  localizeError: (code: string) => string = (code) => code,
): Conversation {
  const turns = new Map<string, EngineTurn>();
  const detailedThinking = new Set(
    snapshot.messages.filter(({ activity }) => activity?.kind === "reasoning").map(({ runId }) => runId),
  );
  for (const message of snapshot.messages) {
    let turn = turns.get(message.runId);
    if (!turn) {
      turn = {
        id: message.runId,
        status: "completed",
        items: [],
        startedAt: message.createdAt / 1000,
        historyOrder: message.seq,
      };
      turns.set(message.runId, turn);
    }
    if (message.role === "user")
      turn.items.push({
        id: message.id,
        historyOrder: message.seq,
        type: "userMessage",
        clientId: message.clientId,
        ...(message.steered ? { steer: true } : {}),
        content: [
          { type: "text", text: message.text },
          ...message.attachments.map((attachment) =>
            attachment.kind === "image"
              ? attachment.url
                ? { type: "image", url: attachment.url, name: attachment.name }
                : { type: "localImage", path: attachment.id, name: attachment.name }
              : {
                  type: "text",
                  text: `Attached file: ${JSON.stringify(attachment.name)}\n${attachment.url ?? attachment.id}`,
                },
          ),
        ],
      });
    else if (message.role === "assistant") {
      turn.status =
        message.status === "running"
          ? "inProgress"
          : message.status === "complete"
            ? "completed"
            : message.status === "cancelled"
              ? "interrupted"
              : "failed";
      if (message.error)
        turn.error = {
          message: localizeError(`harness.error${message.error[0]!.toUpperCase()}${message.error.slice(1)}`),
          code: message.error,
        };
      if (
        snapshot.run?.id === turn.id &&
        typeof snapshot.run.thinking === "boolean" &&
        (snapshot.run.thinking || !detailedThinking.has(turn.id))
      )
        turn.items.push({
          id: `${turn.id}:thinking`,
          type: "reasoning",
          historyOrder: message.seq,
          status: snapshot.run.thinking && turn.status === "inProgress" ? "inProgress" : "completed",
        });
      if (message.text)
        turn.items.push({
          id: message.id,
          type: "agentMessage",
          historyOrder: message.replySeq ?? message.seq,
          text: message.text,
          phase: "final_answer",
          model: message.model ?? undefined,
        });
    } else if (message.activity) turn.items.push(activityItem(message));
    else
      turn.items.push({
        id: message.id,
        type: "mcpToolCall",
        historyOrder: message.seq,
        tool: message.text,
        status: message.status === "running" ? "inProgress" : message.status === "complete" ? "completed" : "failed",
      });
  }
  // A paged history can omit the assistant's original message while a long native
  // run is active. The committed run receipt, not a clipped tool status, is authoritative.
  const receipt = snapshot.run;
  const latest = receipt && turns.get(receipt.id);
  if (latest && receipt) {
    latest.status = ["prepared", "dispatching", "running"].includes(receipt.status)
      ? "inProgress"
      : receipt.status === "complete"
        ? "completed"
        : receipt.status === "cancelled"
          ? "interrupted"
          : "failed";
    if (receipt.error && latest.status === "failed")
      latest.error = {
        message: localizeError(`harness.error${receipt.error[0]!.toUpperCase()}${receipt.error.slice(1)}`),
        code: receipt.error,
      };
    else delete latest.error;
    // Thinking indicators must not be settled prematurely because an initial message is clipped.
    const thinking = latest.items.find((item) => item.id === `${latest.id}:thinking`);
    if (thinking) thinking.status = receipt.thinking && latest.status === "inProgress" ? "inProgress" : "completed";
  }
  for (const turn of turns.values()) {
    turn.items.sort((left, right) => (left.historyOrder ?? 0) - (right.historyOrder ?? 0));
    if (turn.status === "inProgress") continue;
    for (const item of turn.items) if (item.status === "inProgress") item.status = "interrupted";
  }
  return {
    ...harnessSummary(snapshot.conversation),
    ...(snapshot.tokenUsage ? { tokenUsage: snapshot.tokenUsage } : {}),
    threadSettings: {
      runtimeContext: `harness:${snapshot.conversation.runtimeId}`,
      model:
        (snapshot.run?.runtimeId === snapshot.conversation.runtimeId
          ? snapshot.run.model
          : snapshot.runtime?.defaultModel) ?? undefined,
      effort:
        (snapshot.run?.runtimeId === snapshot.conversation.runtimeId
          ? snapshot.run.effort
          : snapshot.runtime?.defaultEffort) ?? undefined,
    },
    modelProvider: snapshot.runtime?.name,
    model:
      (snapshot.run?.runtimeId === snapshot.conversation.runtimeId
        ? snapshot.run.model
        : snapshot.runtime?.defaultModel) ?? undefined,
    turns: [...turns.values()],
    history: {
      revision: snapshot.cursor,
      nextCursor:
        snapshot.history.nextCursor ?? (snapshot.history.hasEarlier ? String(snapshot.history.beforeBytes) : null),
      totalTurns: turns.size,
    },
  };
}
