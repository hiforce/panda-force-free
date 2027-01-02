import { sidebarSessions } from "../core/route-demand.js";
import type { DataView } from "../../shared/data-view.js";
import type { FeatureOptions } from "./ports.js";
import { reportDiagnostic } from "../../shared/diagnostics.js";
import { createSerialPoller } from "../core/serial-poller.js";
import type { SessionSummary } from "../../shared/engine/types.js";
import { threadLastActivityAt } from "../conversation-history/policy.js";

const THREAD_LIST_POLL_MS = 3000;

function threadSummarySignature(threads: readonly DataView<SessionSummary>[]) {
  return JSON.stringify(
    threads.map((thread) => [
      thread.id,
      thread.name,
      thread.preview,
      thread.cwd,
      thread.projectless,
      thread.updatedAt,
      thread.recencyAt,
      thread.status,
      thread.error,
      thread.failure,
      thread.lastError,
      thread.model,
      thread.modelProvider,
      thread.threadSettings?.runtimeContext,
      thread.threadSettings?.effort,
      thread.reasoningEffort,
    ]),
  );
}

type SessionSummarySyncOptions = FeatureOptions<
  "viewUpdates" | "sessions" | "state" | "workspacePreparation",
  "transport" | "status" | "repositories" | "models",
  "synchronization"
> & {
  applyActiveSummary(summary: DataView<SessionSummary>): void;
};

/** Owns the cached session list, summary projection and list polling. */
export function createSessionSummarySync({
  transportPort,
  viewUpdates,
  sessions,
  state,
  workspacePreparation,
  statusPort,
  repositoriesPort,
  modelsPort,
  applyActiveSummary,
}: SessionSummarySyncOptions) {
  let threadListHasFreshData = false;
  let threadListSignature = "";
  let explicit = false;
  const threadListPoller = createSerialPoller({
    read: async (current) => {
      try {
        const result = await transportPort.rpc("thread/list", {
          limit: 50,
          sortKey: "recency_at",
          sortDirection: "desc",
        });
        if (!current()) return;
        const before = threadListSignature;
        const threads = result.data || [];
        applyThreadSummaries(threads);
        if (threads.some((thread) => thread.status?.type === "active")) return 8000;
        return before === threadListSignature ? 30000 : 10000;
      } catch (error) {
        reportDiagnostic("session-list", error);
        return 15000;
      } finally {
        if (current()) statusPort.refreshThreadRowMetadata();
        explicit = false;
      }
    },
    enabled: () =>
      !document.hidden && (explicit || listVisible()) && (state.connected || transportPort.harnessAvailable()),
    interval: THREAD_LIST_POLL_MS,
    hiddenInterval: 8000,
  });
  function applyThreadSummaries(threads: readonly DataView<SessionSummary>[]) {
    threadListHasFreshData = true;
    threads = statusPort.rememberSummaryErrors(threads);
    repositoriesPort.sidebarCache.saveThreads(threads, state.config.home);
    for (const thread of threads) modelsPort.applySessionSettings(thread.id, thread);
    void repositoriesPort.conversations.saveSummaries(threads);
    const nextSignature = threadSummarySignature(threads),
      changed = nextSignature !== threadListSignature;
    threadListSignature = nextSignature;
    const previous = new Map(state.threads.map((thread) => [thread.id, thread]));
    sessions.replaceThreads(
      threads.map((thread) => ({
        ...thread,
        lastActivityAt: Math.max(threadLastActivityAt(thread), previous.get(thread.id)?.lastActivityAt || 0),
      })),
    );
    const summary = state.active && threads.find((thread) => thread.id === state.active?.id);
    if (summary) applyActiveSummary(summary);
    if (changed) viewUpdates.request("sidebar");
    else statusPort.refreshThreadRowMetadata();
    viewUpdates.request("goals");
    viewUpdates.request("status");
    statusPort.syncThreadErrorSurface();
    workspacePreparation.complete("sessions");
  }
  function refreshThreadsSoon() {
    threadListPoller.schedule(600);
  }
  return {
    reset: threadListPoller.reset,
    refresh: () => {
      explicit = true;
      return threadListPoller.run();
    },
    schedule: threadListPoller.schedule,
    get hasFreshData() {
      return threadListHasFreshData;
    },
    applyThreadSummaries,
    refreshThreadsSoon,
  };
}

function listVisible() {
  const page = document.body.dataset.workbenchPage;
  return (
    !page ||
    sidebarSessions() ||
    page === "tasks" ||
    (page === "project" && new URLSearchParams(location.search).get("tab") === "sessions")
  );
}
