import { conversationVisible } from "../core/conversation-visible.js";
import type { ApplicationPorts } from "./ports.js";
import { ACTIVE_THREAD_SYNC_IDLE_MS, type createActiveConversationSync } from "./active-conversation-sync.js";
import type { createSessionSummarySync } from "./session-summary-sync.js";

export function assembleSynchronization({
  active,
  summary,
  loadGoal,
  refreshQueue,
  viewUpdates,
}: {
  active: ReturnType<typeof createActiveConversationSync>;
  summary: ReturnType<typeof createSessionSummarySync>;
  loadGoal: ApplicationPorts["goals"]["loadGoal"];
  refreshQueue: ApplicationPorts["queue"]["refreshMessageQueue"];
  viewUpdates: ApplicationPorts["environment"]["viewUpdates"];
}): ApplicationPorts["synchronization"] {
  let parked: string | undefined;
  let lastRefresh = 0;
  let previousId: string | undefined;
  function resumeSessionSync(focusOnly = false, surfaceChange = false) {
    if (document.hidden) return;
    if (!conversationVisible()) {
      parked = active.activeThreadId();
      summary.reset();
      if (
        surfaceChange &&
        (document.body.dataset.workbenchPage === "tasks" ||
          (document.body.dataset.workbenchPage === "project" &&
            new URLSearchParams(location.search).get("tab") === "sessions"))
      )
        summary.schedule(0);
      return;
    }
    const id = active.activeThreadId();
    if (surfaceChange) {
      const returning = parked && id === parked;
      parked = undefined;
      if (!returning) {
        if (id) active.schedule(ACTIVE_THREAD_SYNC_IDLE_MS);
        return;
      }
    }
    const now = Date.now();
    const elapsed = id === previousId ? now - lastRefresh : Infinity;
    if (focusOnly && elapsed < 15000) return;
    // Visibility restoration always rearms the timer, even on a quick tab switch.
    active.resume();
    if (elapsed < 15000) return;
    previousId = id;
    lastRefresh = now;
    if (id) {
      void loadGoal(id);
      refreshQueue();
    }
    summary.schedule(0);
    viewUpdates.request("status");
  }
  return {
    stopSynchronization() {
      summary.reset();
      active.reset();
    },
    resetActiveThreadSync: active.reset,
    scheduleActiveThreadSync: active.schedule,
    noteActiveStream: active.stream,
    get threadListHasFreshData() {
      return summary.hasFreshData;
    },
    ACTIVE_THREAD_SYNC_IDLE_MS,
    applyThreadSummaries: summary.applyThreadSummaries,
    scheduleThreadListRefresh: summary.schedule,
    refreshThreadList: summary.refresh,
    refreshThreadsSoon: summary.refreshThreadsSoon,
    resumeSessionSync,
    syncTurnSnapshot: active.syncTurnSnapshot,
  };
}
