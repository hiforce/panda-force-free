import { isRecord } from "../../shared/records.js";
import type { RpcRecord } from "../../shared/rpc-types.js";

export type NativeBridgeTurn = RpcRecord & { id: string };

export function isNativeBridgeTurn(value: unknown): value is NativeBridgeTurn {
  return isRecord(value) && typeof value.id === "string" && value.id.length > 0;
}

// Older overload snapshots also report the terminal status as "error".
const turnStatuses = new Set(["completed", "interrupted", "failed", "inProgress", "error"]);
const threadStatuses = new Set(["notLoaded", "idle", "systemError", "active"]);

function isSnapshotTurn(value: unknown): value is NativeBridgeTurn {
  return isNativeBridgeTurn(value) && typeof value.status === "string" && turnStatuses.has(value.status);
}

/** Recovery may act only on a complete native turn snapshot or a projected shared summary. */
export function readNativeTurnState(value: unknown): { turns: NativeBridgeTurn[]; active: boolean } | null {
  if (!isRecord(value) || !isRecord(value.thread)) return null;
  const { status, turns } = value.thread;
  if (!Array.isArray(turns) || !turns.every(isSnapshotTurn)) return null;
  let active = turns.some((turn) => turn.status === "inProgress");
  // Shared summaries contain turns without a thread status wrapper.
  if (status != null) {
    if (!isRecord(status) || typeof status.type !== "string" || !threadStatuses.has(status.type)) return null;
    active ||= status.type === "active";
  }
  return { turns, active };
}
