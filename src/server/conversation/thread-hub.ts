import { statSync } from "node:fs";
import type { HistoryQuery } from "../../shared/data-contracts.js";
import { reportDiagnostic } from "../../shared/diagnostics.js";
import { latestTokenUsage, tokenUsage } from "../../shared/engine/usage.js";
import type { RpcRequest } from "../../shared/rpc-types.js";
import { nativeTurn, resultPage, threadFromResult } from "../protocol/native.js";
import { createConversationHistory } from "./history.js";
import { legacyItemPaginationUnavailable } from "./legacy-history.js";
import { LiveSessionStore } from "./live-session.js";
import { createPagedConversationHistory, readNativeItemPage } from "./paged-history.js";
import { createSharedThreadSubscriptions } from "./shared-subscriptions.js";
import { ThreadMetadataRegistry } from "./thread-metadata.js";
import { createThreadReviewRecorder, type ReviewRecorder } from "./thread-review.js";

export type { ReviewRecorder } from "./thread-review.js";

const LARGE_ROLLOUT_BYTES = 2 * 1024 * 1024;

function assertThreadId(threadId: unknown): asserts threadId is string {
  if (typeof threadId !== "string" || !threadId) throw new Error("Invalid thread id");
}

/** Composes native and browser history with live state and shared-mode subscriptions. */
export function createThreadHub({
  request,
  reviewDiffs,
  sharedMode,
  defaultSessionsRoot,
}: {
  request: RpcRequest;
  reviewDiffs: ReviewRecorder;
  sharedMode: boolean;
  defaultSessionsRoot: string;
}) {
  const metadata = new ThreadMetadataRegistry(request, sharedMode, defaultSessionsRoot);
  const review = createThreadReviewRecorder(reviewDiffs);
  const subscriptions = createSharedThreadSubscriptions(request, sharedMode);
  const liveSessions = new LiveSessionStore();
  async function getThreadMetadata(threadId: string) {
    const revision = metadata.revision;
    const thread = await metadata.get(threadId);
    metadata.assertCurrent(revision);
    return thread;
  }

  const fingerprint = (threadId: string) => metadata.fingerprint(threadId);
  const conversationHistory = createConversationHistory({
    readThread: async (threadId: string) => {
      const revision = metadata.revision;
      const result = await request("thread/read", { threadId, includeTurns: true });
      metadata.assertCurrent(revision);
      metadata.record(result);
      review.recordReviewDiffsFromRpc("thread/read", { threadId }, result);
      const thread = threadFromResult(result);
      if (!thread) throw new Error("Invalid native thread response");
      try {
        const { active, turn: currentTurn } = await readLiveThread(threadId);
        if (active && currentTurn) {
          const index = thread.turns.findIndex((turn) => turn.id === currentTurn.id);
          const stored = index >= 0 ? thread.turns[index] : null;
          const opening = stored?.items?.find((item) => item.type === "userMessage");
          const turn = {
            ...stored,
            ...currentTurn,
            items: [
              ...(opening && !currentTurn.items.some((item) => item.id === opening.id) ? [opening] : []),
              ...currentTurn.items,
            ],
          };
          if (index < 0) thread.turns.push(turn);
          else thread.turns[index] = turn;
        }
      } catch (error) {
        reportDiagnostic("history.live-merge", error);
      }
      metadata.assertCurrent(revision);
      return thread;
    },
    fingerprint,
  });
  const pagedConversationHistory = createPagedConversationHistory({
    request,
    getThread: getThreadMetadata,
    getRollout: (threadId) => metadata.safeRolloutPath(threadId),
    fingerprint,
  });

  async function readNativeConversationHistory(params: HistoryQuery) {
    assertThreadId(params?.threadId);
    if (sharedMode) {
      // Even a small journal can be expensive on a busy disk. Read only the
      // visible page; cache it until history changes. Resolve its trusted rollout path first.
      const revision = metadata.revision;
      await getThreadMetadata(params.threadId);
      metadata.assertCurrent(revision);
      const result = await pagedConversationHistory.read(params);
      metadata.assertCurrent(revision);
      review.recordReviewDiffsFromRpc("thread/turns/list", params, { data: result.history.turns });
      return result;
    }
    return conversationHistory.read(params);
  }

  async function readConversationHistory(params: HistoryQuery) {
    const revision = metadata.revision;
    const result = await readNativeConversationHistory(params);
    metadata.assertCurrent(revision);
    try {
      // Native item pagination omits host questionnaire calls, including completed turns.
      const live = await readLiveThread(params.threadId);
      metadata.assertCurrent(revision);
      const usage = latestTokenUsage(tokenUsage(result.thread.tokenUsage), live.tokenUsage);
      return {
        ...result,
        thread: { ...result.thread, ...(usage ? { tokenUsage: usage } : {}) },
        history: { ...result.history, questionTurns: live.questionTurns || [] },
      };
    } catch (error) {
      metadata.assertCurrent(revision);
      reportDiagnostic("history.questions", error);
      return result;
    }
  }

  async function readBrowserThread(params: HistoryQuery & { includeTurns?: boolean }) {
    assertThreadId(params?.threadId);
    if (!params.includeTurns) return { thread: { ...(await getThreadMetadata(params.threadId)), turns: [] } };
    // Legacy clients and resync requests must use the same bounded reader as
    // normal history loads. A raw thread/read can exceed the WS message limit
    // and disconnect every request sharing the daemon connection.
    const result = await readConversationHistory({ threadId: params.threadId, limit: 20 });
    const { turns, ...history } = result.history;
    return {
      thread: {
        ...result.thread,
        turns,
        history: {
          revision: history.revision,
          nextCursor: history.nextCursor,
          oldestItemId: history.oldestItemId,
          totalItems: history.totalItems,
        },
      },
      history,
    };
  }

  async function readBrowserTurns(params: HistoryQuery & { itemsView?: string; sortDirection?: string }) {
    assertThreadId(params?.threadId);
    const revision = metadata.revision;
    const threadId = params.threadId;
    const query = { ...params, limit: Math.min(params.limit || 1, 20) };
    const pageResult = resultPage(await request("thread/turns/list", { ...query, itemsView: "notLoaded" }), nativeTurn);
    metadata.assertCurrent(revision);
    try {
      const data = await Promise.all(
        pageResult.data.map(async (turn) => {
          const page = await readNativeItemPage(request, { threadId, turnId: turn.id, limit: 20 });
          return { ...turn, itemsView: "summary", items: [...page.data].reverse().map((record) => record.item) };
        }),
      );
      metadata.assertCurrent(revision);
      return { ...pageResult, data };
    } catch (error) {
      metadata.assertCurrent(revision);
      if (!legacyItemPaginationUnavailable(error)) throw error;
      const result = await request("thread/turns/list", { ...query, limit: 1, itemsView: "summary" });
      metadata.assertCurrent(revision);
      return resultPage(result, nativeTurn);
    }
  }

  async function readLiveThread(threadId: unknown) {
    assertThreadId(threadId);
    const revision = metadata.revision;
    if (!metadata.hasRolloutPath(threadId)) {
      const result = sharedMode
        ? { thread: await getThreadMetadata(threadId) }
        : await request("thread/read", { threadId, includeTurns: false });
      metadata.assertCurrent(revision);
      metadata.record(result);
    }
    if (!metadata.hasRolloutPath(threadId))
      return { active: false, turn: null, lastEventAt: null, questionTurns: [], tokenUsage: undefined };
    const safePath = metadata.safeRolloutPath(threadId);
    if (!safePath) throw new Error("Thread rollout is outside the Codex sessions directory");
    if (statSync(safePath).size <= LARGE_ROLLOUT_BYTES) return liveSessions.read(safePath);
    const result = await request("thread/turns/list", {
      threadId,
      limit: 1,
      sortDirection: "desc",
      itemsView: "notLoaded",
    });
    metadata.assertCurrent(revision);
    if (metadata.safeRolloutPath(threadId) !== safePath)
      throw new Error("Thread rollout is outside the Codex sessions directory");
    const turn = resultPage(result, nativeTurn).data[0];
    return liveSessions.read(safePath, { turn });
  }

  function clearHistory() {
    conversationHistory.clear();
    pagedConversationHistory.clear();
  }

  return {
    recordThreadStatus: (threadId: string, status: unknown) => metadata.recordStatus(threadId, status),
    recordFileChangeDiff: review.recordFileChangeDiff,
    observeNativeThreadState() {
      const revision = metadata.revision;
      const isCurrent = () => revision === metadata.revision;
      return {
        isCurrent,
        recordPaths(result: unknown, method?: string) {
          if (isCurrent()) metadata.record(result, method);
        },
        recordReview(method: string, params: { threadId?: string }, result: unknown) {
          if (isCurrent()) review.recordReviewDiffsFromRpc(method, params, result);
        },
      };
    },
    getThreadMetadata,
    async readCompletedTurns(threadId: string, since: number) {
      assertThreadId(threadId);
      const revision = metadata.revision;
      const page = resultPage(
        await request("thread/turns/list", { threadId, limit: 20, sortDirection: "desc", itemsView: "notLoaded" }),
        nativeTurn,
      );
      const turns: Array<{ id: string; startedAt: number; items: unknown[] }> = [];
      let budget = 2000;
      const deadline = performance.now() + 90000;
      for (const turn of page.data.slice(0, 20).reverse()) {
        if (turn.status !== "completed") continue;
        const time = "startedAt" in turn ? turn.startedAt : null;
        const startedAt = typeof time === "number" ? Math.round(time < 1e11 ? time * 1000 : time) : NaN;
        if (!Number.isSafeInteger(startedAt)) throw new Error("Missing turn timestamp");
        if (startedAt < since) continue;
        const items: unknown[] = [];
        let cursor: string | null = null;
        do {
          metadata.assertCurrent(revision);
          if (budget <= 0 || performance.now() > deadline) throw new Error("History read limit exceeded");
          const part = await readNativeItemPage(request, { threadId, turnId: turn.id, cursor: cursor ?? undefined });
          budget -= Math.max(1, part.data.length);
          for (const record of part.data) {
            if (record.turnId !== turn.id) throw new Error("Unexpected turn");
            if (record.item.type === "userMessage" || record.item.type === "agentMessage") items.push(record.item);
          }
          cursor = part.nextCursor;
        } while (cursor);
        turns.push({ id: turn.id, startedAt, items: items.reverse() });
      }
      metadata.assertCurrent(revision);
      return turns;
    },
    readConversationHistory,
    readBrowserThread,
    readBrowserTurns,
    readLiveThread,
    ...subscriptions,
    invalidateHistory(threadId: string) {
      conversationHistory.invalidate(threadId);
      pagedConversationHistory.invalidate(threadId);
    },
    clearHistory,
    setSessionsRoot(root: string) {
      if (!metadata.setRoot(root)) return;
      clearHistory();
      liveSessions.clear();
    },
    get sessionsRoot() {
      return metadata.root;
    },
  };
}
