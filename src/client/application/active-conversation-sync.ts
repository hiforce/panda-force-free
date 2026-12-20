import { conversationVisible } from "../core/conversation-visible.js";
import { harnessId } from "../../shared/engine/session-reference.js";
import type { DataView } from "../../shared/data-view.js";
import type { FeatureOptions } from "./ports.js";
import { reportDiagnostic } from "../../shared/diagnostics.js";
import { createSerialPoller } from "../core/serial-poller.js";
import type { Conversation, EngineTurn, SessionSummary } from "../../shared/engine/types.js";
import { findElements } from "../core/dom.js";

export const ACTIVE_THREAD_SYNC_IDLE_MS = 30000;
export function historyRefreshDelay(active: boolean, managed: boolean, unchanged: boolean, streaming: boolean) {
  if (!active) return unchanged ? 60000 : ACTIVE_THREAD_SYNC_IDLE_MS;
  if (streaming) return 10000;
  return managed ? 1500 : 3500;
}

function recoverVisibleConversation(current: () => boolean, resync: () => Promise<boolean>) {
  requestAnimationFrame(() => {
    if (current() && document.visibilityState !== "hidden") void resync();
  });
}

type ActiveConversationSyncOptions = FeatureOptions<
  "viewUpdates" | "sessions" | "state" | "$",
  "transport" | "status" | "repositories" | "history" | "timing" | "timeline" | "composer" | "viewport",
  "synchronization"
>;

/** Owns active-conversation reads, turn rendering and their request generation. */
export function createActiveConversationSync({
  transportPort,
  viewUpdates,
  sessions,
  state,
  $,
  statusPort,
  repositoriesPort,
  historyPort,
  timingPort,
  timelinePort,
  composerPort,
  viewportPort,
}: ActiveConversationSyncOptions) {
  let activeThreadSyncSignature = "";
  let lastStream = 0,
    lastRead = 0,
    failures = 0,
    requested = false;
  function activeDelay(id: string, busy: boolean, unchanged = false) {
    return historyRefreshDelay(busy, !!harnessId(id), unchanged, Date.now() - lastStream < 8000);
  }
  function schedule(delay: number) {
    if (delay === 0 && activeThreadPoller.pending) {
      requested = true;
      return;
    }
    activeThreadPoller.schedule(delay);
  }
  const activeThreadPoller = createSerialPoller({
    read: async (current) => {
      requested = false;
      lastRead = Date.now();
      const delay = await syncActiveThreadRead(current);
      return requested ? 150 : delay;
    },
    enabled: () =>
      conversationVisible() && Boolean(state.active && (state.connected || transportPort.harnessAvailable())),
    interval: ACTIVE_THREAD_SYNC_IDLE_MS,
  });
  function applyActiveThreadSnapshot(thread: DataView<Conversation>) {
    const previous = state.active;
    sessions.replaceActive(thread);
    // Preview changes do not necessarily emit a native name notification.
    if (previous?.name !== state.active?.name || previous?.preview !== state.active?.preview)
      viewUpdates.request("header");
  }
  function applySummary(summary: DataView<SessionSummary>) {
    const active = state.active;
    if (!active || active.id !== summary.id) return;
    applyActiveThreadSnapshot({ ...active, ...summary, turns: active.turns });
    if (summary.status?.type === "active" && active.status?.type !== "active") schedule(0);
  }

  function resetActiveThreadSync() {
    activeThreadPoller.reset();
    lastStream = lastRead = failures = 0;
    requested = false;
    activeThreadSyncSignature = "";
  }
  async function latestThreadTurn(threadId: string) {
    try {
      const live = await transportPort.rpc("host/thread/live", { threadId });
      if (live?.tokenUsage) {
        sessions.recordTokenUsage(threadId, live.tokenUsage);
        if (threadId === state.active?.id) viewUpdates.request("contextUsage");
      }
      if (live?.active && live.turn) return live.turn;
    } catch (error) {
      reportDiagnostic("live-sessions", error);
    }
    const thread = await historyPort.readConversation(threadId, state.active);
    return thread?.turns?.at(-1) || null;
  }
  function syncTurnSnapshot(turn: DataView<EngineTurn> | undefined, threadId = state.active?.id) {
    const active = state.active;
    if (!turn || !active || threadId !== active.id) return false;
    const root = $("#conversation"),
      turns = [...(active.turns || [])],
      index = turns.findIndex((existing) => existing.id === turn.id);
    if (index < 0) turns.push(turn);
    else turns[index] = turn;
    sessions.setTurns(turns);
    timingPort.recordTurnTiming(turn.id, turn);
    findElements(".conversation-loading", root).forEach((node) => node.remove());
    timelinePort.renderTurn(turn, root);
    composerPort.syncTurnRuntime(turn);
    statusPort.updateThreadListActivity(active.id, {
      status: { type: turn.status === "inProgress" ? "active" : "idle" },
      turnId: turn.id,
      turnStatus: turn.status,
      completed: turn.status !== "inProgress",
      timestamp:
        typeof turn.completedAt === "number" && Number.isFinite(turn.completedAt)
          ? turn.completedAt
          : typeof turn.startedAt === "number" && Number.isFinite(turn.startedAt)
            ? turn.startedAt
            : undefined,
    });
    viewportPort.scrollBottom();
    return true;
  }
  async function syncActiveThreadRead(current: () => boolean) {
    const previous = state.active;
    if (!previous) return ACTIVE_THREAD_SYNC_IDLE_MS;
    const threadId = previous.id;
    let nextDelay = ACTIVE_THREAD_SYNC_IDLE_MS;
    try {
      if (previous.history) {
        const thread = await historyPort.readConversation(threadId, previous, {
          getCurrent: () => state.active,
        });
        if (!current() || threadId !== state.active?.id) return;
        failures = 0;
        const latest = thread.turns.at(-1);
        const busy =
          latest?.status === "inProgress" || thread.status?.type === "active" || !!composerPort.activeTurnId();
        nextDelay = activeDelay(threadId, busy, !!thread.history?.unchanged);
        if (
          thread.history?.unchanged &&
          thread.turns === state.active.turns &&
          thread.status?.type === state.active.status?.type
        ) {
          if (thread.tokenUsage) {
            sessions.recordTokenUsage(threadId, thread.tokenUsage);
            viewUpdates.request("contextUsage");
          }
          return nextDelay;
        }
        applyActiveThreadSnapshot(thread);
        viewUpdates.request("contextUsage");
        repositoriesPort.cacheConversation(thread);
        statusPort.syncThreadErrorsFromTurns(threadId, thread.turns || []);
        if (latest) {
          statusPort.syncThreadErrorSurface(threadId);
          composerPort.syncTurnRuntime(latest);
        } else viewUpdates.request("composerSubmit");
        if (thread.history?.reset || thread.history?.removedItems) {
          viewUpdates.request("conversation", { thread: thread, loadMore: 0 });
        } else if (!thread.history?.unchanged) {
          for (const turn of thread.turns) {
            const old = previous.turns.find((item) => item.id === turn.id);
            if (JSON.stringify(old) !== JSON.stringify(turn)) syncTurnSnapshot(turn, threadId);
          }
        }
        return nextDelay;
      }
      const turn = await latestThreadTurn(threadId);
      if (!current() || threadId !== state.active?.id) return;
      failures = 0;
      if (turn) {
        const signature = JSON.stringify(turn);
        nextDelay = activeDelay(threadId, turn.status === "inProgress", signature === activeThreadSyncSignature);
        if (signature !== activeThreadSyncSignature) {
          activeThreadSyncSignature = signature;
          syncTurnSnapshot(turn, threadId);
        }
      }
    } catch {
      if (!current() || threadId !== state.active?.id) return;
      failures++;
      nextDelay = Math.min(60000, 3000 * 2 ** Math.min(5, failures - 1));
      if (failures === 2)
        recoverVisibleConversation(
          () => current() && threadId === state.active?.id,
          historyPort.resyncActiveConversation,
        );
    } finally {
      if (current() && threadId === state.active?.id) historyPort.syncConversationLoadingSurface(false);
    }
    return nextDelay;
  }
  return {
    activeThreadId: () => state.active?.id,
    applySummary,
    reset: resetActiveThreadSync,
    schedule,
    stream() {
      lastStream = Date.now();
    },
    syncTurnSnapshot,
    resume() {
      if (!state.active || activeThreadPoller.pending) return;
      const elapsed = Date.now() - lastRead;
      if (elapsed < 2000) schedule(2000 - elapsed);
      else void activeThreadPoller.run();
    },
  };
}
