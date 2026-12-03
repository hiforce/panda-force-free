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
  let resumeSessionSyncLastAt = 0;
  function resumeSessionSync() {
    if (document.visibilityState === "hidden" || Date.now() - resumeSessionSyncLastAt < 1500) return;
    resumeSessionSyncLastAt = Date.now();
    const id = active.activeThreadId();
    if (id) void loadGoal(id);
    refreshQueue();
    summary.schedule(0);
    viewUpdates.request("status");
    active.resume();
  }

  return {
    stopSynchronization() {
      summary.reset();
      active.reset();
    },
    resetActiveThreadSync: active.reset,
    scheduleActiveThreadSync: active.schedule,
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
