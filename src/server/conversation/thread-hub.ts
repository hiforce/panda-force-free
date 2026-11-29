import { statSync } from "node:fs";
import { relative, resolve } from "node:path";
import { unifiedDiffFromFileChanges } from "../../shared/codex-surfaces.js";
import type { HistoryQuery } from "../../shared/data-contracts.js";
import { reportDiagnostic } from "../../shared/diagnostics.js";
import { isRecord } from "../../shared/records.js";
import { latestTokenUsage, tokenUsage } from "../../shared/engine/usage.js";
import { resolveSafeRegularFile } from "../path-utils.js";
import { nativeThread, nativeTurn, resultPage, threadFromResult, type NativeThread } from "../protocol/native.js";
import type { ReviewRecorder } from "../engines/runtime-contract.js";
import { createConversationHistory } from "./history.js";
import { legacyItemPaginationUnavailable } from "./legacy-history.js";
import { LiveSessionStore } from "./live-session.js";
import { createPagedConversationHistory, readNativeItemPage } from "./paged-history.js";

const LARGE_ROLLOUT_BYTES = 2 * 1024 * 1024;
const THREAD_METADATA_LIMIT = 1000;
const METADATA_SCAN_PAGES = 10;

/**
 * Owns the per-thread server-side state: rollout paths, thread metadata,
 * shared-mode subscriptions, the conversation history caches and live
 * session reads. Everything that records or serves thread data goes
 * through here.
 */
export function createThreadHub({
  request,
  reviewDiffs,
  sharedMode,
  defaultSessionsRoot,
}: {
  request: import("../../shared/rpc-types.js").RpcRequest;
  reviewDiffs: ReviewRecorder;
  sharedMode: boolean;
  defaultSessionsRoot: string;
}) {
  const threadPaths = new Map<string, string>();
  const threadMetadata = new Map<
    string,
    Pick<NativeThread, "id" | "path" | "cwd" | "canAcceptDirectInput"> & Record<string, unknown>
  >();
  const sharedThreadSubscriptions = new Map<string, Promise<void>>();
  let sessionsRoot = defaultSessionsRoot;
  const liveSessions = new LiveSessionStore();

  function recordFileChangeDiff({
    threadId,
    turnId,
    changes,
  }: {
    threadId?: unknown;
    turnId?: unknown;
    changes?: unknown;
  }) {
    const diff = unifiedDiffFromFileChanges(Array.isArray(changes) ? changes : []);
    if (diff) reviewDiffs.record({ threadId, turnId, diff });
  }

  function recordReviewDiffsFromRpc(method: string, params: { threadId?: string }, result: unknown) {
    if (!["thread/read", "thread/resume", "thread/turns/list"].includes(method)) return;
    const thread = threadFromResult(result);
    const threadId = thread?.id || params?.threadId;
    const turns =
      thread?.turns ||
      (isRecord(result) && Array.isArray(result.data)
        ? result.data.flatMap((value) => {
            const parsed = nativeTurn(value);
            return parsed ? [parsed] : [];
          })
        : []);
    if (typeof threadId !== "string" || !Array.isArray(turns)) return;
    for (const turn of turns) {
      const changes = (turn?.items || []).flatMap((item) =>
        item?.type === "fileChange" && Array.isArray(item.changes) ? item.changes : [],
      );
      const diff = unifiedDiffFromFileChanges(changes);
      if (typeof turn?.id === "string" && diff) reviewDiffs.record({ threadId, turnId: turn.id, diff });
    }
  }

  function recordThreadPathsFromRpc(result: unknown) {
    if (!isRecord(result)) return;
    const threads = [result.thread, ...(Array.isArray(result.data) ? result.data : [])].flatMap((value) => {
      const thread = nativeThread(value);
      return thread ? [thread] : [];
    });
    for (const thread of threads) {
      if (typeof thread?.id === "string" && ("cwd" in thread || "path" in thread)) {
        if (typeof thread?.path === "string") threadPaths.set(thread.id, thread.path);
        const { turns: omitted, history: omittedHistory, ...metadata } = thread;
        threadMetadata.set(thread.id, metadata);
        while (threadMetadata.size > THREAD_METADATA_LIMIT) threadMetadata.delete(threadMetadata.keys().next().value!);
      }
    }
  }

  async function getThreadMetadata(threadId: string) {
    const cached = threadMetadata.get(threadId);
    if (cached) return cached;
    let cursor: string | null = null;
    for (let page = 0; page < METADATA_SCAN_PAGES; page++) {
      const result = await request("thread/list", {
        limit: 100,
        sortKey: "recency_at",
        sortDirection: "desc",
        useStateDbOnly: true,
        ...(cursor ? { cursor } : {}),
      });
      recordThreadPathsFromRpc(result);
      const cached = threadMetadata.get(threadId);
      if (cached) return cached;
      cursor = isRecord(result) && typeof result.nextCursor === "string" ? result.nextCursor : null;
      if (!cursor) break;
    }
    if (sharedMode) {
      const result = await request("thread/read", { threadId, includeTurns: false });
      if (threadFromResult(result)?.id === threadId) {
        recordThreadPathsFromRpc(result);
        const metadata = threadMetadata.get(threadId);
        if (metadata) return metadata;
      }
    }
    throw new Error("Thread not found; refresh the session list");
  }

  function safeRolloutPath(threadId: string) {
    const path = threadPaths.get(threadId);
    if (!path) return null;
    const child = relative(sessionsRoot, resolve(path));
    return child && !child.startsWith("..") ? resolveSafeRegularFile(sessionsRoot, child) : null;
  }

  function fingerprint(threadId: string) {
    try {
      const path = threadPaths.get(threadId);
      if (!path) return null;
      const stat = statSync(path);
      return `${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}`;
    } catch {
      return null;
    }
  }
  const conversationHistory = createConversationHistory({
    readThread: async (threadId: string) => {
      const result = await request("thread/read", { threadId, includeTurns: true });
      recordThreadPathsFromRpc(result);
      recordReviewDiffsFromRpc("thread/read", { threadId }, result);
      const thread = threadFromResult(result);
      if (!thread) throw new Error("Invalid native thread response");
      try {
        const live = await readLiveThread(threadId);
        if (live?.active && live.turn) {
          const index = thread.turns.findIndex((turn) => turn.id === live.turn.id);
          const stored = index >= 0 ? thread.turns[index] : null;
          const opening = stored?.items?.find((item) => item.type === "userMessage");
          const turn = {
            ...stored,
            ...live.turn,
            items: [
              ...(opening &&
              !live.turn.items.some((item: import("../protocol/native.js").NativeItem) => item.id === opening.id)
                ? [opening]
                : []),
              ...live.turn.items,
            ],
          };
          if (index < 0) thread.turns.push(turn);
          else thread.turns[index] = turn;
        }
      } catch (error) {
        reportDiagnostic("history.live-merge", error);
      }
      return thread;
    },
    fingerprint,
  });
  const pagedConversationHistory = createPagedConversationHistory({
    request,
    getThread: getThreadMetadata,
    getRollout: safeRolloutPath,
    fingerprint,
  });

  async function readNativeConversationHistory(params: HistoryQuery) {
    if (typeof params?.threadId !== "string" || !params.threadId) throw new Error("Invalid thread id");
    if (sharedMode) {
      // Even a small journal can be expensive on a busy disk. Read only the
      // visible page; cache it until history changes. Resolve its trusted rollout path first.
      await getThreadMetadata(params.threadId);
      const result = await pagedConversationHistory.read(params);
      recordReviewDiffsFromRpc("thread/turns/list", params, { data: result.history.turns });
      return result;
    }
    return conversationHistory.read(params);
  }

  async function readConversationHistory(params: HistoryQuery) {
    const result = await readNativeConversationHistory(params);
    try {
      // Native item pagination omits host questionnaire calls, including completed turns.
      const live = await readLiveThread(params.threadId);
      const usage = latestTokenUsage(tokenUsage(result.thread.tokenUsage), live.tokenUsage);
      return {
        ...result,
        thread: { ...result.thread, ...(usage ? { tokenUsage: usage } : {}) },
        history: { ...result.history, questionTurns: live.questionTurns || [] },
      };
    } catch (error) {
      reportDiagnostic("history.questions", error);
      return result;
    }
  }

  async function readBrowserThread(params: HistoryQuery & { includeTurns?: boolean }) {
    if (typeof params?.threadId !== "string" || !params.threadId) throw new Error("Invalid thread id");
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
    if (typeof params?.threadId !== "string" || !params.threadId) throw new Error("Invalid thread id");
    const threadId = params.threadId;
    const query = { ...params, limit: Math.min(params.limit || 1, 20) };
    const pageResult = resultPage(await request("thread/turns/list", { ...query, itemsView: "notLoaded" }), nativeTurn);
    try {
      const data = await Promise.all(
        pageResult.data.map(async (turn) => {
          const page = await readNativeItemPage(request, { threadId, turnId: turn.id, limit: 20 });
          return { ...turn, itemsView: "summary", items: [...page.data].reverse().map((record) => record.item) };
        }),
      );
      return { ...pageResult, data };
    } catch (error) {
      if (!legacyItemPaginationUnavailable(error)) throw error;
      return resultPage(await request("thread/turns/list", { ...query, limit: 1, itemsView: "summary" }), nativeTurn);
    }
  }

  async function subscribeSharedThread(value: unknown) {
    const thread = nativeThread(value);
    if (!sharedMode || thread?.canAcceptDirectInput !== true) return;
    let subscription = sharedThreadSubscriptions.get(thread.id);
    if (!subscription) {
      // Reading history alone does not subscribe this connection to SSH's events
      // or approvals. Resume the already-loaded thread without replacing policy.
      subscription = request("thread/resume", { threadId: thread.id, excludeTurns: true }).then(() => {});
      sharedThreadSubscriptions.set(thread.id, subscription);
      subscription.catch(() => {
        if (sharedThreadSubscriptions.get(thread.id) === subscription) sharedThreadSubscriptions.delete(thread.id);
      });
    }
    await subscription;
  }

  async function readLiveThread(threadId: unknown) {
    if (typeof threadId !== "string" || !threadId) throw new Error("Invalid thread id");
    let path = threadPaths.get(threadId);
    if (!path) {
      const result = sharedMode
        ? { thread: await getThreadMetadata(threadId) }
        : await request("thread/read", { threadId, includeTurns: false });
      recordThreadPathsFromRpc(result);
      path = threadPaths.get(threadId);
    }
    if (!path) return { active: false, turn: null, lastEventAt: null, questionTurns: [], tokenUsage: undefined };
    const safePath = safeRolloutPath(threadId);
    if (!safePath) throw new Error("Thread rollout is outside the Codex sessions directory");
    const turn =
      statSync(safePath).size > LARGE_ROLLOUT_BYTES
        ? resultPage(
            await request("thread/turns/list", { threadId, limit: 1, sortDirection: "desc", itemsView: "notLoaded" }),
            nativeTurn,
          ).data[0]
        : undefined;
    return liveSessions.read(safePath, { turn });
  }

  return {
    recordThreadStatus(threadId: string, status: unknown) {
      const metadata = threadMetadata.get(threadId);
      if (metadata && isRecord(status) && typeof status.type === "string")
        threadMetadata.set(threadId, { ...metadata, status });
    },
    recordFileChangeDiff,
    recordReviewDiffsFromRpc,
    recordThreadPathsFromRpc,
    getThreadMetadata,
    readConversationHistory,
    readBrowserThread,
    readBrowserTurns,
    readLiveThread,
    subscribeSharedThread,
    invalidateHistory(threadId: string) {
      conversationHistory.invalidate(threadId);
      pagedConversationHistory.invalidate(threadId);
    },
    clearHistory() {
      conversationHistory.clear();
      pagedConversationHistory.clear();
    },
    dropSubscription: (threadId: string) => sharedThreadSubscriptions.delete(threadId),
    markSubscribed: (threadId: string) => sharedThreadSubscriptions.set(threadId, Promise.resolve()),
    clearSubscriptions: () => sharedThreadSubscriptions.clear(),
    setSessionsRoot(root: string) {
      sessionsRoot = root;
    },
    get sessionsRoot() {
      return sessionsRoot;
    },
  };
}
