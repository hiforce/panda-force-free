import type { DataView } from "../../shared/data-view.js";
import type { SessionStatus } from "../../shared/engine/types.js";

export function sessionListStatus(
  status: DataView<SessionStatus> | undefined,
  state: string | undefined,
  pending: boolean,
) {
  const activeFlags = Array.isArray(status?.activeFlags) ? status.activeFlags : [];
  if (pending || state === "needs-approval" || activeFlags.some((flag) => /approval|input/i.test(flag)))
    return "workbench.needsReview";
  if (state === "running" || status?.type === "active") return "common.inProgress";
  if (state === "error" || status?.type === "systemError") return "common.failed";
  return state === "completed" ? "sessions.completed" : "common.ready";
}
