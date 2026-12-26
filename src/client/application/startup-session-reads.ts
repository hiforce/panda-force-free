import { messageHtml, setMessageHtml } from "../i18n/index.js";
import { errorMessage, isTransportSwitch } from "../../shared/errors.js";
import type { RpcResults } from "../contracts/rpc.js";
import { storage, STORAGE_KEYS } from "../core/storage.js";
import { createLatestRequestGate } from "../core/request-generation.js";
import { takeStartupRead } from "../startup/reads.js";
import type { FeatureOptions } from "./ports.js";

type SessionStartupPresentationOptions = FeatureOptions<
  "state" | "$" | "sessions" | "viewUpdates" | "workspacePreparation" | "t",
  "repositories" | "notices" | "composer" | "suggestions",
  "startup"
>;

export function createStartupSessionPresentation({
  state,
  $,
  sessions,
  viewUpdates,
  workspacePreparation,
  t,
  repositoriesPort,
  noticesPort,
  composerPort,
  suggestionsPort,
}: SessionStartupPresentationOptions) {
  function loading() {
    if (!state.threads.length)
      setMessageHtml(
        $("#threadList"),
        `<div class="list-state">${messageHtml("workbench.loadingSessions", undefined, t)}</div>`,
      );
  }
  function failed(error: unknown, scheduleRefresh: () => void) {
    const showError = !isTransportSwitch(error);
    if (showError) workspacePreparation.fail("sessions");
    scheduleRefresh();
    if (!state.threads.length) {
      const cached = repositoriesPort.sidebarCache.read();
      if (cached?.threads.length) {
        sessions.replaceThreads(cached.threads);
        viewUpdates.request("sidebar");
      } else
        setMessageHtml(
          $("#threadList"),
          `<div class="list-state">${messageHtml("errors.couldNotLoadSessions", undefined, t)}</div>`,
        );
    }
    if (showError) noticesPort.addPersistentError(errorMessage(error));
  }
  function restoreDraft() {
    if (state.active) return;
    composerPort.restoreComposerDraft();
    suggestionsPort.renderContextTray();
  }
  return { start: () => workspacePreparation.start("sessions"), loading, failed, restoreDraft };
}

type SessionStartupOptions = FeatureOptions<
  "state" | "configurationReadiness",
  "transport" | "navigation" | "synchronization" | "models",
  "startup"
> & {
  preload(refreshAccount: boolean): void;
  presentation: ReturnType<typeof createStartupSessionPresentation>;
};

/** Owns the initial read generation, cached resume ordering and session readiness. */
export function createStartupSessionReads({
  state,
  configurationReadiness,
  transportPort,
  navigationPort,
  synchronizationPort,
  modelsPort,
  preload,
  presentation,
}: SessionStartupOptions) {
  const initialLoadGate = createLatestRequestGate();
  function invalidateInitialLoad() {
    initialLoadGate.next();
  }
  async function loadInitial(refreshAccount = false) {
    presentation.start();
    const generation = initialLoadGate.next(),
      current = () => initialLoadGate.isCurrent(generation);
    preload(refreshAccount);
    presentation.loading();
    const models = modelsPort.loadModels({ force: synchronizationPort.threadListHasFreshData });
    const rememberedId = storage.get(STORAGE_KEYS.activeThread);
    const rememberedThread = navigationPort.startupThreadAllowed(rememberedId) ? rememberedId : null;
    const cachedConversation = navigationPort.restoreCachedStartup(rememberedThread, current);
    if (state.active?.history) synchronizationPort.scheduleActiveThreadSync(0);
    const threads = takeStartupRead("threads", () =>
      transportPort.rpc("thread/list", { limit: 50, sortKey: "recency_at", sortDirection: "desc" }),
    )
      .then(async (result: RpcResults["thread/list"]) => {
        if (!current()) return;
        synchronizationPort.applyThreadSummaries(result.data || []);
        synchronizationPort.scheduleThreadListRefresh();
        await configurationReadiness.ready;
        if (!current()) return;
        await cachedConversation;
        if (!current()) return;
        if (!state.active && rememberedThread && rememberedThread === storage.get(STORAGE_KEYS.activeThread))
          await navigationPort.openThread(rememberedThread);
      })
      .catch((error: unknown) => {
        if (!current()) return;
        presentation.failed(error, () => synchronizationPort.scheduleThreadListRefresh());
      });
    const profiles = configurationReadiness.ready.then(() => (current() ? modelsPort.loadPermissionProfiles() : null));
    await Promise.allSettled([models, threads, profiles]);
    if (current()) {
      presentation.restoreDraft();
      if (typeof window !== "undefined") window.dispatchEvent(new Event("panda-force:resume-finished"));
    }
  }
  return { invalidateInitialLoad, loadInitial };
}
