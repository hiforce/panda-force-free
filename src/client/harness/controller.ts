import { runtimeModelCatalog as loadRuntimeCatalog } from "../runtime-models/model-catalog.js";
import type { ComposerMemoryMode, HarnessBrowserBoundary, HarnessCreationWorkspace } from "../contracts/harness.js";
import { runtimeModelCatalog as projectRuntimeCatalog } from "../../shared/harness/runtime-selection.js";
import { harnessId } from "../../shared/engine/session-reference.js";
import { harnessPresentation } from "../../shared/harness/presentation.js";
import type { HarnessCatalog } from "../../shared/harness/contracts.js";
import type { Translate, MessageId } from "../../shared/i18n/messages.js";
import type { StateReader, StateStore } from "../contracts/ownership.js";
import type { ComposerPort, NavigationPort, ModelsPort, NoticesPort } from "../contracts/features.js";
import {
  conversationsPath,
  createHarnessSnapshotReads,
  type HarnessSnapshot,
  type HarnessSnapshotReads,
} from "./api.js";
import { createHarnessConversationRpc } from "./conversation-rpc.js";
import { createHarnessObservation } from "./conversation-observation.js";
import { runtimeRequest } from "../runtime-access/request.js";
import { createHarnessRuntimeControls } from "./runtime-picker.js";
import { parseWorkbenchRoute } from "../navigation/workbench-route.js";
import { HarnessInteractionView } from "./permission-card.js";
import { HarnessPermissionPreferences } from "./permission-preferences.js";
import { HarnessTurnCommands } from "./turn-commands.js";
import { HarnessRuntimeCatalogs, type HarnessCatalogScope } from "./runtime-catalogs.js";
function selectRuntime(
  catalog: HarnessCatalog | null,
  threadId: string | undefined,
  selected: string,
  snapshots: Pick<HarnessSnapshotReads, "get">,
) {
  const id = harnessId(threadId);
  const runtimeId = id
    ? snapshots.get(id)?.conversation.runtimeId
    : threadId
      ? "codex"
      : selected || catalog?.defaultRuntimeId;
  return catalog?.runtimes.find((entry) => entry.id === runtimeId);
}

function sessionModelContext(threadId: string, snapshots: Pick<HarnessSnapshotReads, "get">) {
  const id = harnessId(threadId);
  if (!id) return "codex";
  const runtimeId = snapshots.get(id)?.conversation.runtimeId;
  return runtimeId ? `harness:${runtimeId}` : null;
}

/** Composer selection owns no conversation state; navigation, model controls and drafts keep their existing ports. */
export function createHarnessController(options: {
  t: Translate;
  state: StateReader<"harness">;
  subscribe: StateStore["subscribe"];
  composer: ComposerPort;
  memoryMode: ComposerMemoryMode;
  creationKey(): string | null;
  creation(): HarnessCreationWorkspace | null;
  navigation: NavigationPort;
  models: ModelsPort;
  notices: NoticesPort;
  emit(message: unknown): void;
}) {
  const { t, state } = options;
  const api = runtimeRequest(t);
  const lifecycle = new AbortController();
  const snapshots = createHarnessSnapshotReads(api, t);
  const turns = new HarnessTurnCommands(t, api);
  const interactions = new HarnessInteractionView(t, {
    recover: (id) => api(`${conversationsPath}/${id}/recover`, "POST", {}),
    respond: (id, request, option) =>
      api(`${conversationsPath}/${id}/permissions`, "POST", { id: request, optionId: option }),
    report: (error) => options.notices.addPersistentError(error),
  });
  const catalogs = new HarnessRuntimeCatalogs(
    {
      conversation: { ...loadRuntimeCatalog(t, true), list: () => api<HarnessCatalog>("/api/harness-runtimes") },
      creation: loadRuntimeCatalog(t, "creation"),
    },
    t,
    catalogLoaded,
    (scope, runtime) => picker.discovered(scope, runtime),
  );
  let selected = "",
    selectedExplicitly = false,
    previousActive = "",
    modelsContext = "",
    ready = false,
    disposed = false;
  const presentation = (value: HarnessSnapshot) =>
    harnessPresentation(value, (code) => t(code as Extract<MessageId, `harness.error${string}`>));
  const current = () => harnessId(state.active?.id);
  const context = () => state.active?.id || `new:${state.newSessionProjectId || "personal"}`;
  const runtime = () => selectRuntime(catalogs.read("conversation"), state.active?.id, selected, snapshots);
  const managed = () => !!current() || (!state.active && !!selected && selected !== "codex");
  const permissions = new HarnessPermissionPreferences(t, {
    capture() {
      const id = current();
      return {
        id,
        sessionId: context(),
        runtime: runtime(),
        managed: managed(),
        conversation: id ? snapshots.get(id)?.conversation : undefined,
      };
    },
    async save(id, permissionMode) {
      const value = await snapshots.read(id);
      const result = await api<HarnessSnapshot>(`${conversationsPath}/${id}`, "PATCH", {
        permissionMode,
        revision: value.conversation.revision,
      });
      snapshots.remember(result);
    },
    changed: () => options.models.syncModelLabel(),
  });
  const { picker, selection } = createHarnessRuntimeControls({
    trigger: document.querySelector<HTMLButtonElement>("#harnessButton")!,
    t,
    catalogs,
    notices: options.notices,
    read() {
      const creationKey = options.creationKey();
      return {
        session: context(),
        active: state.active,
        managedId: current(),
        conversationRuntimeId: runtime()?.id,
        creationKey,
        creation: creationKey ? options.creation() : null,
      };
    },
    switchActions: {
      sync() {
        if (disposed) return;
        sync();
        picker.refresh();
      },
      composer: options.composer,
      readManaged: snapshots.read,
      selectManaged: (id, runtimeId, revision) =>
        api<HarnessSnapshot>(`${conversationsPath}/${id}`, "PATCH", { runtimeId, revision }),
      importNative: (threadId, runtimeId, confirmedId) =>
        api<HarnessSnapshot>("/api/personal/harness/import", "POST", { threadId, runtimeId, confirmedId }),
      remember: snapshots.remember,
      async adopt(id, result) {
        const atDestination = () => {
          const route = parseWorkbenchRoute();
          return route.page === "task" && route.id === id;
        };
        return (await options.navigation.openThread(id, presentation(result), atDestination)) && atDestination();
      },
      selectNew(id) {
        selected = id;
        selectedExplicitly = true;
      },
    },
  });
  function syncRoute() {
    picker.sync();
    if (options.creationKey() && !catalogs.read("creation")) void catalogs.load("creation").catch(() => {});
    options.memoryMode.sync(!!catalogs.read("conversation"));
  }
  function sync() {
    const value = runtime();
    if (value) {
      const managed = !!current() || options.memoryMode.selected() || (!state.active && selected !== "codex"),
        next = managed ? `harness:${value.id}` : "codex",
        previous = modelsContext;
      if (next !== previous) {
        modelsContext = next;
        if (managed || previous) void options.models.loadModels({ attempts: 1 }).catch(() => {});
      }
    }
    syncRoute();
  }
  function catalogLoaded(scope: HarnessCatalogScope, catalog: HarnessCatalog) {
    if (scope === "creation") return picker.sync();
    if (!selectedExplicitly || !catalog.runtimes.some((value) => value.id === selected && value.enabled))
      selected = catalog.defaultRuntimeId;
    sync();
  }
  const pageReadSignal = () => AbortSignal.any([lifecycle.signal, AbortSignal.timeout(30000)]);
  const observation = createHarnessObservation({
    currentId: current,
    visible: () => document.visibilityState !== "hidden",
    read: (id) => snapshots.read(id, undefined, pageReadSignal()),
    present: presentation,
    emit: options.emit,
    sync,
    render: (snapshot) => interactions.render(snapshot),
    report: (error) => options.notices.addPersistentError(error, { key: "harness-read" }),
    recovered: () => options.notices.removePersistentError("harness-read"),
  });
  const boundary: HarnessBrowserBoundary = {
    syncRoute,
    managed,
    canSteer: (turnId) => {
      const id = current();
      const result = id ? snapshots.get(id) : null;
      return result?.conversation.activeRunId === turnId && result.canSteer === true;
    },
    context: () =>
      current() || (!state.active && !!selected && selected !== "codex")
        ? `harness:${runtime()?.id || `pending:${current()}`}`
        : "codex",
    sessionModelContext: (threadId) => sessionModelContext(threadId, snapshots),
    controls: (view) => permissions.controls(view),
    async applyRuntime(sessionId, runtimeId) {
      if (sessionId !== context()) throw Error(t("sessionview.sessionChanged"));
      return selection.choose(runtimeId);
    },
    applyPermission: (sessionId, mode) => permissions.apply(sessionId, mode),
    available: () =>
      !!current() ||
      options.memoryMode.selected() ||
      (!!runtime() && runtime()!.id !== "codex" && runtime()!.status === "ready"),
    rpc: createHarnessConversationRpc({
      api,
      t,
      snapshots,
      permissions,
      turns,
      memoryMode: options.memoryMode,
      present: presentation,
      readSignal: pageReadSignal,
      runtime,
      modelCatalog: async ({ id }) => projectRuntimeCatalog(await catalogs.discover("conversation", id)),
      canStart: () => !options.creationKey(),
      startRuntime: () => selected || catalogs.read("conversation")?.defaultRuntimeId || "codex",
      sync,
      deleted(id) {
        selection.forget(id);
        options.notices.removePersistentError("harness-read");
        if (current() === id) {
          observation.invalidate();
          interactions.activate(null);
        }
      },
    }),
  };
  let unsubscribe: (() => void) | undefined;
  function bind() {
    if (ready) return;
    ready = true;
    picker.bind();
    unsubscribe = options.subscribe((change) => {
      if (["active", "newSessionProjectId"].includes(change.field)) {
        if (!state.active && previousActive) {
          selectedExplicitly = false;
          selected = catalogs.read("conversation")?.defaultRuntimeId ?? "";
        }
        previousActive = state.active?.id ?? "";
        observation.invalidate();
        sync();
        interactions.activate(current());
      }
    });
    window.addEventListener(
      "panda-force:harness-runtimes-updated",
      () => {
        catalogs.invalidate("creation");
        catalogs.invalidate("conversation", true);
        picker.refreshCreation();
        void catalogs.load("conversation").catch(() => {});
      },
      { signal: lifecycle.signal },
    );
    void catalogs.load("conversation").catch(() => {});
    void observation.start();
  }
  return {
    boundary,
    bind,
    sync,
    localize() {
      sync();
      picker.refresh();
      observation.refreshPresentation();
      interactions.refreshLabels();
    },
    close: picker.close,
    destroy() {
      disposed = true;
      catalogs.dispose();
      observation.dispose();
      lifecycle.abort();
      unsubscribe?.();
      selection.destroy();
      picker.destroy();
      interactions.dispose();
    },
  };
}
