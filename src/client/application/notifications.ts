import { projectSessionNotification } from "./session-state-notifications.js";
import { createConversationNotificationRenderer } from "./session-live-notifications.js";
import type { ApplicationPorts } from "./ports.js";
import type { FeatureOptions } from "./ports.js";
import type { createInputDeliveryEvents } from "./delivery.js";
import type { NativeSessionEvent } from "./session-notification-data.js";

type Ports =
  | "messages"
  | "models"
  | "status"
  | "notices"
  | "timing"
  | "goals"
  | "approvals"
  | "synchronization"
  | "usage"
  | "account"
  | "composer"
  | "viewport"
  | "review";
type Options = FeatureOptions<"viewUpdates" | "mutations" | "sessions" | "state" | "$", Ports, "notifications"> & {
  inputEvents: ReturnType<typeof createInputDeliveryEvents>;
};

/** Session summaries and input receipts are consumed before filtering the active conversation. */
export function assembleNotifications(options: Options): ApplicationPorts["notifications"] {
  const { state, inputEvents, goalsPort, approvalsPort, modelsPort, synchronizationPort } = options;
  const render = createConversationNotificationRenderer(options);
  const belongsToActiveThread = (p: Record<string, unknown>) =>
    Boolean(state.active) && (!p.threadId || p.threadId === state.active?.id);

  function onNotification(method: string, value: Record<string, unknown>) {
    const p: NativeSessionEvent = value;
    if (method === "thread/queue/changed") {
      inputEvents.queueChanged(p.threadId);
      return;
    }
    if ((method === "item/started" || method === "item/completed") && p.item?.type === "userMessage") {
      inputEvents.userItem(p.item, p.turnId, p.threadId);
    }
    // A missing thread id does not authorize attaching a global failure to the active conversation.
    const eventThreadId = typeof p.threadId === "string" && p.threadId ? p.threadId : null;
    projectSessionNotification(method, p, eventThreadId, state.active?.id, options);
    if (method === "thread/goal/cleared" && p.threadId) {
      goalsPort.clearGoal(p.threadId);
      return;
    }
    if (method === "goal/status/changed" || method === "goal/progress" || method === "thread/goal/updated") {
      goalsPort.applyGoalStatusEvent(method, p);
      return;
    }
    if (method === "serverRequest/resolved") {
      if (p.requestId !== undefined) approvalsPort.resolveServerRequest(p.requestId);
      return;
    }
    if (
      (method.startsWith("item/") || method.startsWith("turn/") || (method === "error" && p.threadId)) &&
      !belongsToActiveThread(p)
    ) {
      if (method === "turn/completed") {
        modelsPort.maybeNotifyTaskCompleted(p);
        synchronizationPort.refreshThreadsSoon();
      }
      return;
    }
    if (method.startsWith("item/") && eventThreadId && eventThreadId === state.active?.id)
      synchronizationPort.noteActiveStream();
    render(method, p, eventThreadId);
  }
  return { belongsToActiveThread, onNotification };
}
