import type { SessionActivity } from "../../shared/data-contracts.js";
import type { DataView } from "../../shared/data-view.js";
import type { EngineTurn } from "../../shared/engine/types.js";
import type { SessionRuntime } from "../contracts/conversation-ports.js";

type RuntimeTurn = Pick<EngineTurn, "id" | "status"> & { historyTailId?: string };
type RuntimeSession = { id: string; turns?: readonly DataView<RuntimeTurn>[] };
type RuntimeEntry = NonNullable<ReturnType<SessionRuntime["get"]>> & { retired?: string[] };

const terminalStatuses = new Set(["completed", "interrupted", "cancelled", "canceled", "failed", "error", "errored"]);

// One record per session owns native turn identity and local failures. DOM and
// thread summaries are projections; navigating between sessions never resets it.
export function createSessionRuntime() {
  const sessions = new Map<string, RuntimeEntry>();
  function ensure(id: string) {
    const current = sessions.get(id);
    if (current) return current;
    const entry: RuntimeEntry = {};
    sessions.set(id, entry);
    return entry;
  }
  function acceptsTurn(id: string, turnId?: string) {
    const entry = sessions.get(id),
      running = entry?.turn?.status === "inProgress" ? entry.turn.id : "";
    return !turnId || (!entry?.retired?.includes(turnId) && (!running || running === turnId));
  }
  function latestStatus(thread: RuntimeSession | null, history = thread) {
    const runtime = thread && sessions.get(thread.id)?.turn;
    const tail = history?.turns?.at(-1);
    if (!runtime) return tail?.status || "";
    // A notification may arrive before its turn is persisted. The tail captured
    // with that event distinguishes old history from genuinely newer history.
    if (!tail || runtime.id === tail.id || runtime.historyTailId === tail.id)
      return runtime.status === "idle" && tail && runtime.id === tail.id
        ? tail.status
        : runtime.status || tail?.status || "";
    return tail.status || runtime.status || "";
  }
  function activeTurnId(thread: RuntimeSession | null) {
    if (!thread?.id) return "";
    const status = latestStatus(thread),
      entry = sessions.get(thread.id),
      tail = thread.turns?.at(-1);
    if (terminalStatuses.has(status)) return "";
    if (status === "inProgress") {
      if (tail?.status === "inProgress" && tail.id !== entry?.turn?.historyTailId && tail.id !== entry?.turn?.id)
        return tail.id;
      return (
        (entry?.turn?.status === "inProgress" ? entry.turn.id : "") || (tail?.status === "inProgress" ? tail.id : "")
      );
    }
    return entry?.turn?.status === "inProgress" ? entry.turn.id : "";
  }
  function update(id: string, { status, turnId, turnStatus, completed = false, historyTailId }: SessionActivity = {}) {
    if (!id || (turnId && sessions.get(id)?.retired?.includes(turnId)) || (completed && !acceptsTurn(id, turnId)))
      return false;
    const entry = ensure(id);
    if (turnId && entry.turn?.id && turnId !== entry.turn.id)
      entry.retired = [...(entry.retired || []), entry.turn.id].slice(-32);
    if (turnId && turnStatus) entry.turn = { id: turnId, status: turnStatus, historyTailId };
    // An uncorrelated idle snapshot can belong to the previous request. Only
    // a matching turn lifecycle event ends a known running turn.
    if (status && status.type !== "active" && (turnId || status.type !== "idle") && entry.turn?.status === "inProgress")
      entry.turn = { ...entry.turn, status: status.type === "idle" ? "idle" : "failed" };
    return true;
  }
  return {
    get: (id?: string) => (id === undefined ? undefined : sessions.get(id)),
    latestStatus,
    activeTurnId,
    acceptsTurn,
    update,
    observeTurn(id: string, turn?: DataView<RuntimeTurn>, historyTailId?: string) {
      if (!id || !turn?.id) return;
      // Rendering an old turn is not a lifecycle event for the active turn.
      if (!acceptsTurn(id, turn.id)) {
        if (historyTailId !== turn.id || sessions.get(id)?.retired?.includes(turn.id)) return;
        // A newly persisted tail can reveal a start notification missed offline.
        if (turn.status === "inProgress")
          update(id, { status: { type: "active" }, turnId: turn.id, turnStatus: turn.status, historyTailId });
        else return;
      }
      update(id, {
        turnId: turn.id,
        turnStatus: turn.status,
        historyTailId,
        status: { type: turn.status === "inProgress" ? "active" : "idle" },
        completed: turn.status !== "inProgress",
      });
    },
    rememberError(id: string, error: NonNullable<RuntimeEntry["error"]>) {
      if (id && acceptsTurn(id, error?.turnId)) ensure(id).error = error;
    },
    clearError(id: string) {
      const entry = sessions.get(id);
      if (entry) delete entry.error;
    },
    remove: (id: string) => sessions.delete(id),
    clear: () => sessions.clear(),
  } satisfies SessionRuntime;
}
