import { localizeText, setMessageHtml } from "../i18n/index.js";
import type { RpcResults } from "../contracts/rpc.js";
import { errorCode, errorMessage } from "../../shared/errors.js";
import type { HistoryPort } from "../contracts/conversation-ports.js";
import type { FeatureOptions } from "./ports.js";
import { findElement } from "../core/dom.js";

import { mergeConversationHistory } from "../conversation-history/merge.js";

// Reads and merges paged history with navigation guards and explicit recovery.
export function assembleHistory({
  transportPort,
  selection,
  viewUpdates,
  mutations,
  sessions,
  $,
  t,
  state,
  repositoriesPort,
  noticesPort,
}: FeatureOptions<
  "selection" | "viewUpdates" | "mutations" | "sessions" | "$" | "t" | "state",
  "transport" | "repositories" | "notices",
  "history"
>): HistoryPort {
  const INITIAL_CONVERSATION_HISTORY_LIMIT = 20;
  const BACKGROUND_CONVERSATION_HISTORY_LIMIT = 100;
  // Reconnection, polling and pagination can overlap. Share only identical reads
  // within the same navigation, never the caller's merge or any turn mutation.
  const reads = new Map<string, Promise<RpcResults["host/thread/history"]>>();
  function readPage(params: Record<string, unknown> & { threadId: string; cursor?: string }) {
    const generation = selection.current;
    const key = JSON.stringify([generation, params]);
    const pending = reads.get(key);
    if (pending) return pending;
    const fetchPage = () => transportPort.rpc("host/thread/history", params);
    const request = fetchPage()
      .catch(async (error: unknown) => {
        if (errorCode(error) !== "bridge_timeout") throw error;
        // The transport switches away from a timed-out socket before this retry.
        if (
          !selection.isCurrent(generation) ||
          (params.cursor && !ownsEarlierPage(params.threadId, generation, params.cursor)) ||
          (typeof document !== "undefined" && document.visibilityState === "hidden")
        )
          throw error;
        return fetchPage();
      })
      .finally(() => reads.delete(key));
    reads.set(key, request);
    return request;
  }
  function syncConversationLoadingSurface(loading: boolean) {
    const root = $("#conversation");
    if (!root) return;
    const existing = findElement("[data-conversation-loading]", root);
    if (!loading) {
      existing?.remove();
      return;
    }
    if (existing) return;
    const notice = document.createElement("div");
    notice.className = "conversation-loading-notice";
    notice.dataset.conversationLoading = "true";
    notice.setAttribute("role", "status");
    notice.setAttribute("aria-live", "polite");
    setMessageHtml(notice, '<span class="conversation-loading-spinner" aria-hidden="true"></span><span></span>');
    localizeText(notice.lastElementChild, "workbench.loadingConversation", undefined, t);
    root.prepend(notice);
  }
  let conversationResyncInFlight = false,
    conversationResyncLastAt = 0;
  async function resyncActiveConversation() {
    const threadId = state.active?.id;
    if (!threadId || conversationResyncInFlight || Date.now() - conversationResyncLastAt < 10000) return false;
    conversationResyncInFlight = true;
    conversationResyncLastAt = Date.now();
    const generation = selection.current;
    syncConversationLoadingSurface(true);
    const notice = findElement("[data-conversation-loading]", $("#conversation"));
    if (notice?.lastElementChild)
      localizeText(notice.lastElementChild, "workbench.refreshingConversation", undefined, t);
    try {
      const thread = await readConversation(threadId, state.active, {
        getCurrent: () => state.active,
      });
      if (generation !== selection.current || state.active?.id !== threadId) return false;
      if (!thread) throw new Error(t("errors.couldNotRefreshConversation"));
      sessions.replaceActive(thread);
      repositoriesPort.cacheConversation(thread);
      viewUpdates.request("header");
      viewUpdates.request("conversation", { thread: thread, loadMore: 0 });
      viewUpdates.request("sidebar");
      noticesPort.toast(t("workbench.conversationResynchronized"));
      return true;
    } catch (error) {
      console.warn("[panda-force] conversation resync failed:", error);
      if (!selection.isCurrent(generation) || state.active?.id !== threadId) return false;
      if (errorCode(error) === "bridge_timeout" && state.active.turns?.length) {
        // Keep the readable conversation and let the active poller continue.
        if (typeof document === "undefined" || document.visibilityState !== "hidden")
          noticesPort.toast(t("errors.couldNotRefreshConversation"));
      } else noticesPort.addPersistentError(errorMessage(error) || t("errors.couldNotRefreshConversation"));
      return false;
    } finally {
      conversationResyncInFlight = false;
      if (state.active?.id === threadId) syncConversationLoadingSurface(false);
    }
  }
  const readConversation: HistoryPort["readConversation"] = async (
    id,
    previous,
    { limit = BACKGROUND_CONVERSATION_HISTORY_LIMIT, getCurrent } = {},
  ) => {
    try {
      const response = await readPage({
        threadId: id,
        revision: previous?.history?.revision,
        compact: !!previous?.history?.revision && !!previous.turns,
        oldestItemId: previous?.history?.oldestItemId,
        limit,
      });
      if (response.history) {
        // A load-older request may finish while this refresh is in flight. Merge
        // against the current view so the older page is not overwritten.
        const current = getCurrent?.();
        const base = current?.id === id ? current : previous;
        if (response.history.unchanged && base?.turns && base.history?.revision === response.history.revision) {
          return {
            ...base,
            ...response.thread,
            turns: base.turns,
            history: { ...base.history, reset: false, removedItems: false, unchanged: true },
          };
        }
        const thread = mergeConversationHistory(base, response);
        return {
          ...thread,
          history: {
            ...thread.history,
            reset: response.history.mode === "snapshot",
            removedItems: Boolean(response.history.removedItemIds?.length),
            unchanged:
              response.history.mode === "delta" &&
              !response.history.removedItemIds?.length &&
              !response.history.questionTurns?.some((turn) => turn.items?.length) &&
              !response.history.turns.length,
          },
        };
      }
    } catch (error) {
      if (!/not available|unknown|unsupported|method not found/i.test(errorMessage(error) || "")) throw error;
    }
    const result = await transportPort.rpc("thread/read", { threadId: id, includeTurns: true });
    return { ...previous, ...result.thread };
  };
  const conversationItemCount: HistoryPort["conversationItemCount"] = (thread) => {
    return (thread?.turns || []).reduce((count, turn) => count + (turn.items || []).length, 0);
  };
  function ownsEarlierPage(id: string, generation: number, cursor: string) {
    return selection.isCurrent(generation) && state.active?.id === id && state.active.history?.nextCursor === cursor;
  }
  const prefetchEarlierConversation: HistoryPort["prefetchEarlierConversation"] = async (thread, navigationId) => {
    const id = thread?.id,
      cursor = thread?.history?.nextCursor;
    if (!id || !cursor || !selection.isCurrent(navigationId)) return;
    try {
      const result = await readPage({
        threadId: id,
        cursor,
        limit: BACKGROUND_CONVERSATION_HISTORY_LIMIT,
      });
      if (!ownsEarlierPage(id, navigationId, cursor)) return;
      const merged = mergeConversationHistory(state.active, result, { page: true });
      sessions.replaceActive(merged);
      repositoriesPort.cacheConversation(merged);
    } catch (error) {
      // Background history is an enhancement. The latest page is already usable;
      // leave the existing load-older control to retry the request on demand.
      console.warn("[panda-force] background conversation history failed:", errorMessage(error) || error);
    }
  };
  const loadEarlierConversation: HistoryPort["loadEarlierConversation"] = async (thread) => {
    if (!thread) return;
    const current = state.active?.id === thread.id ? state.active : thread;
    const id = current.id,
      generation = selection.current,
      cursor = current.history?.nextCursor;
    if (!cursor) return;
    const result = await readPage({
      threadId: id,
      cursor,
      limit: BACKGROUND_CONVERSATION_HISTORY_LIMIT,
    }).catch((error: unknown) => {
      if (ownsEarlierPage(id, generation, cursor)) throw error;
      return null;
    });
    if (!result || !ownsEarlierPage(id, generation, cursor)) return;
    const merged = mergeConversationHistory(state.active, result, { page: true });
    sessions.replaceActive(merged);
    repositoriesPort.cacheConversation(merged);
    mutations.set("turnWindow", null);
    // Projection still belongs to the caller so the loading feedback covers its render.
    return merged;
  };
  return {
    syncConversationLoadingSurface,
    readConversation,
    BACKGROUND_CONVERSATION_HISTORY_LIMIT,
    INITIAL_CONVERSATION_HISTORY_LIMIT,
    conversationItemCount,
    prefetchEarlierConversation,
    loadEarlierConversation,
    resyncActiveConversation,
  };
}
