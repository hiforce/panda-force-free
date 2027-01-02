import { projectTimeline, type TimelineEntry } from "../../ai-core/browser.js";
import type { Conversation, EngineItem, EngineTurn } from "../engine/types.js";
import type { HarnessConversationSnapshot, HarnessConversation, HarnessMessage, HarnessTimeline } from "./contracts.js";
import { harnessConversationId } from "../engine/session-reference.js";
export function harnessSummary(conversation: Omit<HarnessConversation, "owner" | "historyBytes">): Conversation {
  return {
    id: harnessConversationId(conversation.id),
    name: conversation.title,
    model: conversation.selection?.model ?? undefined,
    threadSettings: {
      runtimeContext: "harness:" + conversation.runtimeId,
      model: conversation.selection?.model ?? undefined,
      effort: conversation.selection?.effort ?? undefined,
    },
    cwd: conversation.cwd,
    createdAt: conversation.createdAt / 1000,
    updatedAt: conversation.updatedAt / 1000,
    status: { type: conversation.activeRunId ? "active" : "idle" },
    canAcceptDirectInput: true,
    ...(conversation.memoryPrivate ? { memoryPrivate: true } : {}),
    turns: [],
  };
}
type ItemPayload = Omit<EngineItem, "id" | "historyOrder" | "status">;

function activityItem(message: HarnessMessage): ItemPayload {
  const activity = message.activity!;
  switch (activity.kind) {
    case "plan":
      return { type: "plan", plan: activity.steps };
    case "reasoning":
      return { type: "reasoning", summary: message.text };
    case "commentary":
      return {
        type: "agentMessage",
        phase: "commentary",
        text: message.text,
        model: message.model ?? undefined,
      };
    case "command":
      return {
        type: "commandExecution",
        command: activity.command,
        aggregatedOutput: message.text,
        exitCode: activity.exitCode,
      };
    case "files":
      return { type: "fileChange", changes: activity.paths.map((path) => ({ path })) };
    case "tool":
      return { type: "mcpToolCall", tool: activity.name, server: activity.server };
  }
}
function presentItem(entry: TimelineEntry<HarnessTimeline>): ItemPayload {
  if (entry.kind === "thinking") return { type: "reasoning" };
  const { message } = entry;
  switch (entry.kind) {
    case "user":
      return {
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
      };
    case "activity":
      return activityItem(message);
    case "answer":
      return { type: "agentMessage", text: message.text, phase: entry.phase, model: message.model ?? undefined };
    case "tool":
      return { type: "mcpToolCall", tool: message.text, ...(message.toolKind ? { kind: message.toolKind } : {}) };
  }
}

/** Compatibility is confined to the shared browser presentation boundary, not native engine adapters. */
export function harnessPresentation(
  snapshot: HarnessConversationSnapshot,
  localizeError: (code: string) => string = (code) => code,
): Conversation {
  const turns: EngineTurn[] = projectTimeline<HarnessTimeline, ItemPayload>(
    snapshot.messages,
    snapshot.run,
    presentItem,
  ).map((turn) => {
    const code = turn.error;
    return {
      id: turn.id,
      historyOrder: turn.historyOrder,
      status: turn.status,
      startedAt: turn.startedAtMs / 1000,
      ...(turn.completedAtMs === undefined ? {} : { completedAt: turn.completedAtMs / 1000 }),
      ...(code
        ? { error: { message: localizeError(`harness.error${code[0]!.toUpperCase()}${code.slice(1)}`), code } }
        : {}),
      items: turn.items.map(({ payload, ...item }) => ({ ...item, ...payload })),
    };
  });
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
    turns,
    history: {
      revision: snapshot.cursor,
      nextCursor:
        snapshot.history.nextCursor ?? (snapshot.history.hasEarlier ? String(snapshot.history.beforeBytes) : null),
      totalTurns: turns.length,
    },
  };
}
