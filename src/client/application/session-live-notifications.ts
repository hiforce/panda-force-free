import type { MessagesPort } from "../contracts/conversation-ports.js";
import type { FeatureOptions } from "./ports.js";
import { createActivityNotificationHandler } from "./activity-notifications.js";
import type { NativeSessionEvent } from "./session-notification-data.js";

type LivePorts =
  | "account"
  | "usage"
  | "models"
  | "composer"
  | "messages"
  | "status"
  | "synchronization"
  | "review"
  | "notices"
  | "timing"
  | "viewport";
type LiveOptions = FeatureOptions<"viewUpdates" | "mutations" | "sessions" | "state" | "$", LivePorts, "notifications">;

const completedStates = new Set(["failed", "declined", "interrupted", "cancelled", "canceled"]);

function renderItem(
  method: string,
  p: NativeSessionEvent & { turnId: string },
  messagesPort: Pick<MessagesPort, "upsertItem" | "appendAssistantDelta">,
  activity: ReturnType<typeof createActivityNotificationHandler>,
) {
  if (method === "item/started" && p.item) {
    messagesPort.upsertItem({ ...p.item, status: "inProgress" }, p.turnId, undefined, true, true);
    return;
  }
  if (method === "item/completed" && p.item) {
    const status = p.item.status && completedStates.has(p.item.status) ? p.item.status : "completed";
    messagesPort.upsertItem(
      {
        ...p.item,
        status,
        ...(p.item.type === "agentMessage" ? { receivedAt: p.pandaReceivedAt } : {}),
      },
      p.turnId,
      undefined,
      true,
      true,
    );
    return;
  }
  if (method === "item/agentMessage/delta" && p.itemId && p.delta !== undefined) {
    messagesPort.appendAssistantDelta({ ...p, itemId: p.itemId, delta: p.delta });
    return;
  }
  if (p.itemId) activity(method, { ...p, itemId: p.itemId });
}

/** Render active content and leave background session state to the summary projection. */
export function createConversationNotificationRenderer(options: LiveOptions) {
  const {
    $,
    accountPort,
    composerPort,
    messagesPort,
    modelsPort,
    mutations,
    noticesPort,
    reviewPort,
    sessions,
    state,
    statusPort,
    synchronizationPort,
    timingPort,
    usagePort,
    viewportPort,
    viewUpdates,
  } = options;
  const activity = createActivityNotificationHandler(state, messagesPort, viewportPort);

  function complete(p: NativeSessionEvent, explicitThread: string | null) {
    const turn = p.turn;
    if (turn?.id) timingPort.recordTurnTiming(turn.id, { ...turn, completedAt: turn.completedAt ?? p.pandaReceivedAt });
    if (!explicitThread && (turn?.status === "failed" || turn?.error)) {
      noticesPort.addPersistentError(turn.error || "Codex turn failed", {
        key: turn.id ? `turn:${turn.id}` : undefined,
      });
    }
    if ((!p.threadId || p.threadId === state.active?.id) && (!turn?.id || composerPort.activeTurnId() === turn.id))
      composerPort.setActiveTurnId("");
    if (turn?.items)
      for (const item of turn.items)
        messagesPort.upsertItem(
          item.type === "agentMessage" ? { ...item, receivedAt: p.pandaReceivedAt } : item,
          turn.id,
        );
    if (turn?.id) timingPort.syncWorkedForDivider(turn.id, timingPort.turnDurationMs(turn));
    viewUpdates.request("status");
    modelsPort.maybeNotifyTaskCompleted(p);
    synchronizationPort.scheduleActiveThreadSync(0);
    synchronizationPort.refreshThreadsSoon();
  }

  function rename(p: NativeSessionEvent) {
    const name = p.threadName || p.name;
    const thread = state.threads.find((entry) => entry.id === p.threadId);
    if (thread) sessions.upsertSummary({ id: thread.id, name });
    if (state.active?.id === p.threadId) mutations.edit("active", (record) => (record.name = name));
    viewUpdates.request("sidebar");
    viewUpdates.request("header");
    if (!$("#summaryPanel").hidden) viewUpdates.request("details");
  }

  return function render(method: string, p: NativeSessionEvent, explicitThread: string | null) {
    if (method.startsWith("item/") && p.turnId)
      return renderItem(method, { ...p, turnId: p.turnId }, messagesPort, activity);
    switch (method) {
      case "account/updated":
        usagePort.resetUsage();
        void accountPort.loadAccount(true);
        if (usagePort.usagePageVisible()) void usagePort.loadUsage();
        return;
      case "account/rateLimits/updated":
        usagePort.applyPushedUsageLimits(p);
        return;
      case "thread/started":
        if (p.thread) {
          statusPort.clearThreadError(p.thread.id);
          sessions.upsertSummary(p.thread);
          viewUpdates.request("sidebar");
        }
        return;
      case "thread/name/updated":
        return rename(p);
      case "turn/started":
        if (!p.threadId || p.threadId === state.active?.id) composerPort.setActiveTurnId(p.turn?.id || "");
        synchronizationPort.scheduleActiveThreadSync(0);
        return;
      case "turn/diff/updated":
        if (p.turnId && (!p.threadId || !state.active?.id || p.threadId === state.active.id))
          reviewPort.recordTurnReview(p.turnId, p.diff || "", "native");
        return;
      case "turn/completed":
        return complete(p, explicitThread);
      case "thread/tokenUsage/updated":
        if (typeof p.threadId === "string" && p.tokenUsage)
          sessions.recordTokenUsage(
            p.threadId,
            p.tokenUsage,
            p.pandaReceivedAt ? Date.parse(p.pandaReceivedAt) : Date.now(),
          );
        if (p.threadId === state.active?.id) viewUpdates.request("contextUsage");
        return;
      case "thread/status/changed":
        if (p.threadId && p.threadId === state.active?.id) {
          mutations.edit("active", (record) => (record.status = p.status));
          synchronizationPort.scheduleActiveThreadSync(0);
        }
        synchronizationPort.refreshThreadsSoon();
        return;
      case "error":
        if (!explicitThread)
          noticesPort.addPersistentError(p.error || p.message || "Codex error", {
            key: p.turnId ? `turn:${p.turnId}` : p.id ? `codex:${p.id}` : undefined,
          });
    }
  };
}
