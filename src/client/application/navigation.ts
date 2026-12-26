import { parkMessageComposer } from "../composer/message-composer-placement.js";
import { localizeText, setMessageHtml, setOpaqueText } from "../i18n/index.js";
import { errorMessage, errorStatus } from "../../shared/errors.js";

import { storage, STORAGE_KEYS } from "../core/storage.js";
import { parseWorkbenchRoute } from "../navigation/workbench-route.js";

import type { DataView } from "../../shared/data-view.js";
import type { Conversation, SessionSummary } from "../../shared/engine/types.js";
import type { NavigationPort } from "../contracts/shell-ports.js";
import type { RequestGate } from "../contracts/platform.js";
import type { FeatureOptions } from "./ports.js";

type NavigationOptions = FeatureOptions<
  "selection" | "viewUpdates" | "mutations" | "sessions" | "state" | "$" | "t" | "configurationReadiness",
  | "projects"
  | "composer"
  | "goals"
  | "synchronization"
  | "timeline"
  | "review"
  | "suggestions"
  | "models"
  | "status"
  | "viewport"
  | "history"
  | "repositories"
  | "queue"
  | "notices"
  | "workspace",
  "navigation"
>;
type Session = DataView<SessionSummary>;

function isCurrentDestination(selection: RequestGate, id: number, canAdopt?: () => boolean) {
  return selection.isCurrent(id) && (canAdopt?.() ?? true);
}

function rememberActiveThread(id: string | null) {
  if (id) storage.set(STORAGE_KEYS.activeThread, String(id));
  else storage.remove(STORAGE_KEYS.activeThread);
}

function threadHasTurns(thread: Session): thread is DataView<Conversation> {
  return Boolean(thread.turns?.length);
}

function startupThreadAllowed(id?: string | null) {
  if (!id) return false;
  if (location.pathname === "/") return true;
  const route = parseWorkbenchRoute();
  return route.page === "task" && route.id === id;
}

function showOpenedConversation(options: NavigationOptions, thread: Session, fromCache = false) {
  const {
    $,
    viewUpdates,
    mutations,
    sessions,
    state,
    composerPort,
    synchronizationPort,
    timelinePort,
    reviewPort,
    suggestionsPort,
    modelsPort,
    statusPort,
    viewportPort,
    historyPort,
  } = options;
  parkMessageComposer();
  viewportPort.resetAutoScroll();
  viewportPort.syncConversationScrollSurface();
  synchronizationPort.resetActiveThreadSync();
  sessions.replaceActive(thread);
  rememberActiveThread(thread.id);
  const settings = state.sessionSettings.get(thread.id);
  if (settings) modelsPort.applySessionSettings(thread.id, settings);
  composerPort.restoreComposerDraft();
  mutations.set("turnWindow", null);
  timelinePort.clearConversationRuntime();
  mutations.collection("changes").clear();
  reviewPort.resetReviewState();
  suggestionsPort.closeComposerAutocomplete();
  suggestionsPort.renderContextTray();
  viewUpdates.request("contextUsage");
  viewUpdates.request("header");
  viewUpdates.request("sidebar");
  viewUpdates.request("status");
  if (threadHasTurns(thread)) {
    viewUpdates.request("conversation", { thread: thread, loadMore: 0 });
    composerPort.syncTurnRuntime(thread.turns.at(-1));
    viewportPort.scrollOpenedThreadToBottom();
  } else {
    setMessageHtml(
      $("#conversation"),
      `<div class="list-state conversation-loading">${fromCache ? "No conversation history loaded. Send a message to continue." : "Loading conversation…"}</div>`,
    );
    statusPort.syncThreadErrorSurface(thread.id);
    viewUpdates.request("pendingMessages");
  }
  historyPort.syncConversationLoadingSurface(fromCache);
}

async function restoreCachedStartup(options: NavigationOptions, id: string | null, current: () => boolean) {
  const { selection, repositoriesPort, synchronizationPort, state, sessions, viewUpdates, configurationReadiness } =
    options;
  const generation = selection.current;
  // Restore the small sidebar before reading/deserializing a conversation.
  void repositoriesPort.conversations.summaries().then((summaries) => {
    if (
      current() &&
      generation === selection.current &&
      !repositoriesPort.cachedSidebar &&
      !synchronizationPort.threadListHasFreshData &&
      !state.threads.length &&
      summaries?.length
    ) {
      sessions.replaceThreads(summaries);
      viewUpdates.request("sidebar");
    }
  });
  const thread = id && startupThreadAllowed(id) ? await repositoriesPort.conversations.load(id) : null;
  if (!current() || generation !== selection.current || state.active) return;
  if (!thread) return;
  await configurationReadiness.ready;
  if (!current() || generation !== selection.current || state.active || id !== storage.get(STORAGE_KEYS.activeThread))
    return;
  repositoriesPort.conversations.remember(thread, { persisted: true });
  showOpenedConversation(options, thread, true);
  if (state.connected) synchronizationPort.scheduleActiveThreadSync(0);
}

function renderFailedOpen(
  options: NavigationOptions,
  error: unknown,
  attempt: {
    id: string;
    cached: Session | null;
    summary: Session | null;
    deferTransition: boolean;
    retryOpen(): void;
  },
) {
  const { id, cached, summary, deferTransition, retryOpen } = attempt;
  const { $, t, state, historyPort, viewUpdates, statusPort, synchronizationPort, noticesPort } = options;
  if (errorStatus(error) === 401) {
    historyPort.syncConversationLoadingSurface(false);
    if (!cached && !deferTransition && summary && state.active?.id === id) {
      const surface = document.createElement("div");
      surface.className = "list-state conversation-loading";
      const message = document.createElement("p"),
        button = document.createElement("button");
      localizeText(message, "common.historyRequiresSignIn", undefined, t);
      localizeText(button, "common.signInAgain", undefined, t);
      button.type = "button";
      button.onclick = () => dispatchEvent(new Event("panda-force:reauthenticate"));
      surface.append(message, button);
      $("#conversation").replaceChildren(surface);
    }
    return;
  }
  if (cached) {
    historyPort.syncConversationLoadingSurface(false);
    viewUpdates.request("approvals");
    synchronizationPort.scheduleActiveThreadSync(0);
    return;
  }
  if (deferTransition) {
    noticesPort.addPersistentError(errorMessage(error) || "Could not load side task");
    return;
  }
  if (!summary || state.active?.id !== id) return;
  const surface = document.createElement("div");
  surface.className = "list-state conversation-loading";
  localizeText(surface, "common.historyLoadFailed", undefined, t);
  const retry = document.createElement("button");
  retry.type = "button";
  localizeText(retry, "common.retry", undefined, t);
  retry.onclick = retryOpen;
  surface.append(retry);
  $("#conversation").replaceChildren(surface);
  statusPort.syncThreadErrorSurface(id);
  historyPort.syncConversationLoadingSurface(false);
  viewUpdates.request("pendingMessages");
}

function createSessionOpening(options: NavigationOptions) {
  const {
    $,
    viewUpdates,
    state,
    selection,
    sessions,
    historyPort,
    statusPort,
    synchronizationPort,
    composerPort,
    goalsPort,
    repositoriesPort,
    queuePort,
  } = options;
  async function openThread(id: string, fallbackSummary: Session | null = null, canAdopt?: () => boolean) {
    viewUpdates.request("sessionOpened", id);
    composerPort.saveComposerDraft();
    repositoriesPort.pruneConversationCaches();
    if (state.active?.turns?.length || repositoriesPort.conversations.has(state.active?.id))
      repositoriesPort.cacheConversation(state.active);
    const navigationId = selection.next();
    if (!repositoriesPort.conversations.has(id)) await repositoriesPort.conversations.load(id);
    if (!isCurrentDestination(selection, navigationId, canAdopt)) return false;
    void goalsPort.loadGoal(id);
    const listedSummary = state.threads.find((x) => x.id === id),
      cached = repositoriesPort.conversations.get(id),
      summary = listedSummary || fallbackSummary || cached,
      deferTransition = Boolean(fallbackSummary && !listedSummary && !cached);
    const showThread = (thread: Session) => showOpenedConversation(options, thread, Boolean(cached));
    if (!deferTransition) {
      synchronizationPort.resetActiveThreadSync();
      rememberActiveThread(id);
      if (summary) showThread(cached ? { ...summary, ...cached } : summary);
    }
    try {
      const thread = await historyPort.readConversation(id, cached || summary, {
        limit: cached
          ? historyPort.BACKGROUND_CONVERSATION_HISTORY_LIMIT
          : historyPort.INITIAL_CONVERSATION_HISTORY_LIMIT,
      });
      if (!isCurrentDestination(selection, navigationId, canAdopt)) return false;
      if (state.active?.id === id) composerPort.saveComposerDraft();
      repositoriesPort.cacheConversation(thread);
      if (cached && state.active?.id === id && thread.history?.unchanged) {
        sessions.replaceActive(thread);
        viewUpdates.request("header");
        composerPort.syncTurnRuntime(thread.turns.at(-1));
      } else showThread(thread);
      historyPort.syncConversationLoadingSurface(false);
      if (!thread.turns?.length) {
        setMessageHtml(
          $("#conversation"),
          '<div class="list-state conversation-loading">No conversation history loaded. Send a message to continue.</div>',
        );
        statusPort.syncThreadErrorSurface(thread.id);
        viewUpdates.request("pendingMessages");
      }
      void queuePort.refreshMessageQueue(id);
      viewUpdates.request("approvals");
      // Let the latest messages paint before requesting a larger older page.
      const shouldPrefetch =
        thread.history?.nextCursor &&
        historyPort.conversationItemCount(thread) < historyPort.BACKGROUND_CONVERSATION_HISTORY_LIMIT;
      if (shouldPrefetch)
        requestAnimationFrame(() =>
          requestAnimationFrame(() => void historyPort.prefetchEarlierConversation(thread, navigationId)),
        );
      const busy = thread.status?.type === "active" || thread.turns?.at(-1)?.status === "inProgress";
      synchronizationPort.scheduleActiveThreadSync(busy ? 1000 : synchronizationPort.ACTIVE_THREAD_SYNC_IDLE_MS);
      return true;
    } catch (error) {
      if (!isCurrentDestination(selection, navigationId, canAdopt)) return false;
      renderFailedOpen(options, error, {
        id,
        cached,
        summary,
        deferTransition,
        retryOpen: () => void openThread(id, fallbackSummary),
      });
      return false;
    }
  }
  return openThread;
}

// Own the destination and new-session transition, with history loading managed separately.
export function assembleNavigation(options: NavigationOptions): NavigationPort {
  const {
    $,
    t,
    state,
    selection,
    mutations,
    viewUpdates,
    sessions,
    projectsPort,
    workspacePort,
    composerPort,
    goalsPort,
    synchronizationPort,
    timelinePort,
    reviewPort,
    suggestionsPort,
  } = options;
  const openThread = createSessionOpening(options);
  function defaultNewSessionProject() {
    const route = parseWorkbenchRoute();
    if (route.page === "project") return route.id || null;
    if (route.page === "tasks") return null;
    return state.active
      ? projectsPort.businessProjects.projectForSession(state.active.id)?.id || null
      : state.newSessionProjectId || null;
  }
  const startNewTask: NavigationPort["startNewTask"] = ({
    saveCurrentDraft = true,
    projectId = defaultNewSessionProject(),
    keepRoute = false,
  } = {}) => {
    const fromSessionList = parseWorkbenchRoute().page === "tasks";
    parkMessageComposer();
    if (saveCurrentDraft) composerPort.saveComposerDraft();
    mutations.set("newSessionProjectId", projectId);
    goalsPort.closeGoalDialog();
    composerPort.composerHistory.setReplay([]);
    selection.next();
    synchronizationPort.resetActiveThreadSync();
    rememberActiveThread(null);
    sessions.replaceActive(null);
    // A global session-list creation is a fresh destination, not a clone of the last conversation.
    if (fromSessionList && !projectId) workspacePort.resetNewSessionWorkspace();
    if (!keepRoute) viewUpdates.request("newTask");
    viewUpdates.request("workspaceContext");
    mutations.set("composerMentions", []);
    mutations.set("composerAttachments", []);
    mutations.set("turnWindow", null);
    timelinePort.clearConversationRuntime();
    mutations.collection("changes").clear();
    reviewPort.resetReviewState();
    suggestionsPort.closeComposerAutocomplete();
    localizeText($("#threadTitle"), "common.newSession", undefined, t);
    setOpaqueText($("#threadPath"), state.projectless ? "" : $("#projectPath").textContent);
    composerPort.restoreComposerDraft();
    composerPort.setPlanMode(false);
    suggestionsPort.renderContextTray();
    viewUpdates.request("contextUsage");
    viewUpdates.request("composerLayout");
    if (!$("#summaryPanel").hidden) viewUpdates.request("details");
    timelinePort.showEmpty();
    viewUpdates.request("sidebar");
    viewUpdates.request("goals");
    viewUpdates.request("status");
    if (!keepRoute) $("#prompt").focus();
  };
  function bind() {
    $("#newTask").onclick = () => startNewTask();
    globalThis.addEventListener("panda-force:authenticated", () => {
      const route = parseWorkbenchRoute();
      if (route.page === "task" && route.id && route.id === state.active?.id) void openThread(route.id);
    });
  }
  return {
    bind,
    openThread,
    startNewTask,
    get threadNavigationGeneration() {
      return selection.current;
    },
    invalidateNavigation: () => selection.next(),
    rememberActiveThread,
    startupThreadAllowed,
    restoreCachedStartup: (id, current) => restoreCachedStartup(options, id, current),
  };
}
