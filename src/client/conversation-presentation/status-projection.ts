import type { DataView } from "../../shared/data-view.js";
import type { SessionSummary } from "../../shared/engine/types.js";
import type { Translate } from "../../shared/i18n/messages.js";
import { isRecord } from "../../shared/records.js";
import type { SessionRuntime, SessionStatusProjection } from "../contracts/conversation-ports.js";

type Session = DataView<SessionSummary>;
type RuntimeProjection = Pick<SessionRuntime, "get" | "activeTurnId" | "latestStatus">;

function errorMessage(value: unknown) {
  let message = "";
  if (typeof value === "string") message = value.trim();
  else if (isRecord(value)) {
    const { message: direct, error, failure } = value;
    message = String(
      direct || (isRecord(error) && error.message) || error || (isRecord(failure) && failure.message) || failure || "",
    ).trim();
  }
  return ["failed", "error", "errored", "systemerror"].includes(message.toLowerCase()) ? "" : message;
}

function statusType(status: unknown) {
  return typeof status === "string" ? status : isRecord(status) ? status.type : undefined;
}

function errorStatus(status: unknown) {
  return ["error", "errored", "failed"].includes(String(statusType(status) || "").toLowerCase());
}
function summaryStatusError(thread: Session) {
  const status = thread.status;
  return (
    thread.error ||
    thread.failure ||
    thread.lastError ||
    status?.error ||
    status?.failure ||
    (errorStatus(status) ? status : null)
  );
}

export function createSessionStatusProjection({
  active,
  runtime,
  t,
}: {
  active(): Session | null;
  runtime: RuntimeProjection;
  t: Translate;
}): SessionStatusProjection {
  const activeTurnId = () => runtime.activeTurnId(active());
  function latestSessionTurnStatus(thread: Session) {
    return runtime.latestStatus(thread, active()?.id === thread?.id ? active() : thread);
  }

  function sessionHasSuccessfulLatestTurn(thread: Session) {
    return (
      !sessionHasActiveLatestTurn(thread) &&
      ["completed", "interrupted", "cancelled", "canceled"].includes(latestSessionTurnStatus(thread))
    );
  }
  function sessionHasActiveLatestTurn(thread: Session | null) {
    if (!thread?.id) return false;
    const threadStatus = statusType(thread.status);
    // Native activity can precede the new turn's first persisted visible item.
    if (threadStatus === "active") return true;
    const status = latestSessionTurnStatus(thread);
    if (status === "inProgress") return true;
    if (["completed", "interrupted", "cancelled", "canceled", "failed", "error", "errored"].includes(status))
      return false;
    return Boolean(runtime.activeTurnId(active()?.id === thread.id ? active() : thread));
  }

  function sessionStatusError(thread: Session | null) {
    if (!thread?.id) return null;
    if (sessionHasActiveLatestTurn(thread) || sessionHasSuccessfulLatestTurn(thread)) return null;
    const tracked = runtime.get(thread.id)?.error,
      turn = thread.turns?.at(-1);
    const value = tracked || turn?.error || turn?.failure || summaryStatusError(thread);
    return value
      ? {
          message: errorMessage(value) || t("sessions.taskFailed"),
          turnId: tracked?.turnId || thread.lastError?.turnId,
        }
      : null;
  }
  function deriveSessionStatus(thread = active()) {
    if (!thread?.id) return null;
    const error = sessionStatusError(thread),
      turn = thread.turns?.at(-1),
      turnStatus = latestSessionTurnStatus(thread),
      threadStatus = statusType(thread.status);
    if (error)
      return {
        state: "error",
        label: t("sessions.taskFailed"),
        detail: error.message === t("sessions.taskFailed") ? "" : error.message,
        icon: "triangleAlert",
      };
    if (sessionHasActiveLatestTurn(thread))
      return {
        state: "running",
        label: t("common.inProgress"),
        detail: "",
        icon: "loaderCircle",
      };
    if (["completed", "interrupted", "cancelled", "canceled"].includes(turnStatus))
      return {
        state: "completed",
        label: turnStatus === "completed" ? t("sessions.completed") : t("sessions.stopped"),
        detail: "",
        icon: "check",
      };
    if (["failed", "error", "errored"].includes(turnStatus))
      return {
        state: "error",
        label: t("sessions.taskFailed"),
        detail: "",
        icon: "triangleAlert",
      };
    if (thread === active() && activeTurnId())
      return {
        state: "running",
        label: t("common.inProgress"),
        detail: "",
        icon: "loaderCircle",
      };
    if (threadStatus === "active")
      return {
        state: "running",
        label: t("common.inProgress"),
        detail: "",
        icon: "loaderCircle",
      };
    if (!turn)
      return {
        state: "idle",
        label: t("sessions.notStarted"),
        detail: "",
        icon: "info",
      };
    return {
      state: "syncing",
      label: t("sessions.statusSyncing"),
      detail: "",
      icon: "loaderCircle",
    };
  }
  return {
    sessionStatusError,
    sessionHasActiveLatestTurn,
    sessionHasSuccessfulLatestTurn,
    deriveSessionStatus,
    errorMessage,
    errorStatus,
    summaryStatusError,
  };
}
