import type { SessionActivity } from "../../shared/data-contracts.js";
import type { DataView } from "../../shared/data-view.js";
import type { EngineTurn, SessionSummary } from "../../shared/engine/types.js";
import type { Translate } from "../../shared/i18n/messages.js";
import type { SessionRuntime, SessionStatusProjection } from "../contracts/conversation-ports.js";
import type { StateScope } from "../contracts/ownership.js";
import type { DomLookup, I18nRuntime } from "../contracts/platform.js";
import { findElement, findElements } from "../core/dom.js";

type StatusError = ReturnType<SessionStatusProjection["sessionStatusError"]>;
type Session = DataView<SessionSummary>;

interface StatusOptions extends StateScope<"status"> {
  $: DomLookup;
  t: Translate;
  i18n?: Pick<I18nRuntime, "subscribe">;
  runtime: SessionRuntime;
  refreshWorkbench?(): void;
  onRuntimeChange(): void;
  threadLastActivityAt(thread: Session): number;
  projection: SessionStatusProjection;
  views: {
    status(root: HTMLElement, status: ReturnType<SessionStatusProjection["deriveSessionStatus"]>): void;
    error(root: HTMLElement, error: StatusError): void;
    row(
      row: HTMLElement,
      thread: Session | null,
      meta: HTMLElement,
      activity: {
        error: StatusError;
        running: boolean;
        timestamp: number;
      },
    ): void;
  };
}

// Sidebar rows, banners and the header render the same runtime projection.
export function createSessionStatus({
  $,
  t,
  i18n,
  state,
  mutations,
  runtime,
  refreshWorkbench,
  onRuntimeChange,
  threadLastActivityAt,
  projection,
  views,
}: StatusOptions) {
  const {
    sessionStatusError,
    sessionHasActiveLatestTurn,
    sessionHasSuccessfulLatestTurn,
    deriveSessionStatus,
    errorMessage,
    errorStatus,
    summaryStatusError,
  } = projection;
  function syncSessionStatusSurface() {
    refreshWorkbench?.();
    const root = $("#sessionStatus");
    if (root) views.status(root, deriveSessionStatus());
  }
  function rememberThreadError(threadId: string, value: unknown, turnId?: string) {
    if (!threadId) return;
    const message = errorMessage(value) || t("sessions.taskFailed");
    const details = { message, turnId };
    runtime.rememberError(threadId, details);
    refreshThreadRowMetadata();
    if (state.active?.id === threadId) {
      syncSessionStatusSurface();
      syncThreadErrorSurface(threadId);
    }
  }
  function clearThreadError(threadId: string) {
    if (!threadId) return;
    runtime.clearError(threadId);
    const clear = (thread?: SessionSummary | null) => {
      if (thread) {
        delete thread.error;
        delete thread.failure;
        delete thread.lastError;
      }
    };
    mutations.edit("threads", (threads) => clear(threads.find((item) => item.id === threadId)));
    if (state.active?.id === threadId) mutations.edit("active", clear);
    refreshThreadRowMetadata();
    if (state.active?.id === threadId) {
      syncSessionStatusSurface();
      syncThreadErrorSurface(threadId);
    }
  }
  function syncThreadErrorsFromTurns(threadId: string, turns: readonly DataView<EngineTurn>[] = []) {
    const turn = turns.at(-1);
    if (!turn || !runtime.acceptsTurn(threadId, turn.id)) return;
    if (turn.status === "inProgress") {
      clearThreadError(threadId);
      return;
    }
    if (errorStatus(turn.status) || turn.error || turn.failure)
      rememberThreadError(threadId, turn.error || turn.failure || turn.status, turn.id);
    else if (turn.status === "completed") clearThreadError(threadId);
  }
  function syncThreadErrorSurface(threadId = state.active?.id) {
    if (!threadId || threadId !== state.active?.id) return;
    const root = $("#conversation");
    if (!root) return;
    views.error(root, sessionStatusError(state.active));
  }
  function rememberSummaryErrors(threads: readonly Session[]) {
    return threads.map((thread) => {
      if (sessionHasActiveLatestTurn(thread) || sessionHasSuccessfulLatestTurn(thread)) {
        runtime.clearError(thread.id);
        const { error, failure, lastError, ...clean } = thread;
        return clean;
      }
      const value = summaryStatusError(thread);
      if (value)
        runtime.rememberError(thread.id, {
          message: errorMessage(value) || t("sessions.taskFailed"),
          turnId:
            typeof value === "object" && "turnId" in value && typeof value.turnId === "string"
              ? value.turnId
              : undefined,
        });
      return thread;
    });
  }
  function updateThreadRowMeta(row: HTMLElement, thread: Session | null, meta = findElement(".thread-meta", row)) {
    if (!meta) return;
    const error = sessionStatusError(thread);
    const running = !error && sessionHasActiveLatestTurn(thread);
    views.row(row, thread, meta, { error, running, timestamp: thread ? threadLastActivityAt(thread) : 0 });
  }
  function refreshThreadRowMetadata() {
    refreshWorkbench?.();
    for (const row of findElements(".thread-item", $("#threadList"))) {
      const thread = state.threads.find((thread) => thread.id === row.dataset.id);
      if (thread) updateThreadRowMeta(row, thread);
    }
  }
  function updateThreadListActivity(
    threadId: string,
    { status, turnId, turnStatus, completed = false, timestamp }: SessionActivity = {},
  ) {
    if (!threadId) return;
    const thread = state.active?.id === threadId ? state.active : state.threads.find((item) => item.id === threadId);
    if (
      !runtime.update(threadId, {
        status,
        turnId,
        turnStatus,
        completed,
        historyTailId: thread?.turns?.at(-1)?.id,
      })
    )
      return false;
    const update = (thread?: SessionSummary | null) => {
      if (!thread) return;
      if (status) thread.status = status;
      if (timestamp) thread.lastActivityAt = Math.max(threadLastActivityAt(thread), timestamp);
    };
    mutations.edit("threads", (threads) => update(threads.find((item) => item.id === threadId)));
    if (state.active?.id === threadId) mutations.edit("active", update);
    refreshThreadRowMetadata();
    if (state.active?.id === threadId) {
      syncSessionStatusSurface();
      onRuntimeChange();
    }
    return true;
  }

  i18n?.subscribe(() => refreshThreadRowMetadata());

  return {
    errorStatus,
    deriveSessionStatus,
    syncSessionStatusSurface,
    rememberThreadError,
    clearThreadError,
    syncThreadErrorsFromTurns,
    syncThreadErrorSurface,
    rememberSummaryErrors,
    updateThreadRowMeta,
    refreshThreadRowMetadata,
    updateThreadListActivity,
  };
}
