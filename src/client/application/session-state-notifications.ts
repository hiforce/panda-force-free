import type { ModelsPort, StatusPort, TimingPort } from "../contracts/features.js";
import type { SessionSettings } from "../../shared/engine/types.js";
import type { NativeSessionEvent } from "./session-notification-data.js";

type SessionProjection = {
  statusPort: Pick<
    StatusPort,
    "clearThreadError" | "errorStatus" | "rememberThreadError" | "sessionRuntime" | "updateThreadListActivity"
  >;
  modelsPort: Pick<ModelsPort, "applySessionSettings">;
  timingPort: Pick<TimingPort, "recordTurnTiming">;
};

/** Apply summary and error observations even while the affected conversation is in the background. */
export function projectSessionNotification(
  method: string,
  p: NativeSessionEvent,
  eventThreadId: string | null,
  activeThreadId: string | undefined,
  { statusPort, modelsPort, timingPort }: SessionProjection,
) {
  const activityThreadId = eventThreadId || activeThreadId;
  if (method === "turn/started") {
    if (p.turn?.id)
      timingPort.recordTurnTiming(
        p.turn.id,
        p.turn ? { ...p.turn, startedAt: p.turn.startedAt ?? p.pandaReceivedAt } : { startedAt: p.pandaReceivedAt },
      );
    if (!activityThreadId) return;
    statusPort.clearThreadError(activityThreadId);
    statusPort.updateThreadListActivity(activityThreadId, {
      status: { type: "active" },
      turnId: p.turn?.id,
      turnStatus: "inProgress",
      timestamp: Date.now() / 1000,
    });
  } else if (method === "turn/completed") {
    if (p.turn?.id) timingPort.recordTurnTiming(p.turn.id, p.turn);
    if (!activityThreadId) return;
    statusPort.updateThreadListActivity(activityThreadId, {
      status: { type: "idle" },
      turnId: p.turn?.id,
      turnStatus: p.turn?.status || "completed",
      completed: true,
      timestamp: Date.now() / 1000,
    });
    if (
      eventThreadId &&
      statusPort.sessionRuntime.acceptsTurn(eventThreadId, p.turn?.id) &&
      (p.turn?.status === "failed" || p.turn?.status === "error" || p.turn?.error || p.turn?.failure)
    )
      statusPort.rememberThreadError(eventThreadId, p.turn?.error || p.turn?.failure || p.turn?.status, p.turn?.id);
    else if (
      eventThreadId &&
      statusPort.sessionRuntime.acceptsTurn(eventThreadId, p.turn?.id) &&
      p.turn?.status === "completed"
    )
      statusPort.clearThreadError(eventThreadId);
  } else if (method === "thread/status/changed" && p.threadId) {
    if (p.status?.type === "active") statusPort.clearThreadError(p.threadId);
    statusPort.updateThreadListActivity(p.threadId, { status: p.status });
  } else if (method === "thread/settings/updated" && p.threadId)
    modelsPort.applySessionSettings(p.threadId, p.threadSettings || p.settings || (p as SessionSettings));
  else if (method.startsWith("item/") && activityThreadId)
    statusPort.updateThreadListActivity(activityThreadId, {
      timestamp: Date.now() / 1000,
    });
  if (method === "thread/status/changed" && p.threadId && statusPort.errorStatus(p.status))
    statusPort.rememberThreadError(p.threadId, p.status?.error || p.status?.failure || p.status);
  if (method === "error" && eventThreadId) {
    const failure = p.error || p.message || p;
    statusPort.rememberThreadError(eventThreadId, failure);
  }
}
