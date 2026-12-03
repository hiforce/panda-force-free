import { supportedEffort } from "../../shared/engine/runtime-selection.js";
import { defaultRuntimeModel } from "../../shared/harness/runtime-selection.js";
import { createAnchoredMenu } from "../ui/anchored-menu.js";
import { createApprovals } from "../conversation-interactions/approvals.js";
import { createGoalController } from "../goals/controller.js";
import { createSessionControls } from "../session-controls/controller.js";
import { createSessionRuntime } from "../conversation-interactions/session-runtime.js";
import { createSessionStatus } from "../conversation-interactions/status.js";
import { threadLastActivityAt } from "../conversation-history/policy.js";
import { formatActivityAge } from "../conversation-presentation/activity-age.js";
import { createSessionStatusProjection } from "../conversation-presentation/status-projection.js";
import { renderSessionStatus, renderThreadError } from "../conversation-presentation/status-view.js";
import { renderThreadActivity } from "../sidebar/activity-row.js";
import type { FeatureOptions } from "../application/ports.js";
import type {
  ActivityPort,
  EnvironmentPort,
  ApprovalsPort,
  GoalsPort,
  ModelsPort,
  NoticesPort,
  PanelsPort,
  ReviewPort,
} from "../contracts/features.js";
import type { ActiveCreationSession } from "../contracts/session-workspace.js";
import type { RequestId } from "../../shared/engine/types.js";

type StatusOptions = FeatureOptions<
  "viewUpdates" | "state" | "mutations" | "$" | "t" | "i18n" | "titleOf" | "shortPath" | "escapeHtml",
  never,
  "status"
>;

type GoalOptions = FeatureOptions<
  "viewUpdates" | "state" | "mutations" | "$" | "t" | "escapeHtml",
  "transport" | "timing" | "notices",
  "goals"
> & { activeCreation: ActiveCreationSession };

type ApprovalOptions = FeatureOptions<
  "viewUpdates" | "state" | "mutations",
  "transport" | "turnFrames" | "notices" | "viewport",
  "approvals"
> & {
  presentation: Pick<EnvironmentPort, "$" | "t" | "i18n" | "escapeHtml" | "shortPath">;
  activity: Pick<ActivityPort, "ensureActivity" | "setApprovalWaiting">;
  diffForTurn: ReviewPort["diffForTurn"];
  openReviewPanel: PanelsPort["openReviewPanel"];
};

type ModelOptions = FeatureOptions<
  "viewUpdates" | "state" | "mutations" | "t" | "escapeHtml" | "workspacePreparation",
  "transport" | "notices",
  "models"
>;

export function assembleStatus({
  viewUpdates,
  $,
  t,
  i18n,
  titleOf,
  shortPath,
  escapeHtml,
  state,
  mutations,
}: StatusOptions) {
  const sessionRuntime = createSessionRuntime();
  const {
    errorStatus,
    deriveSessionStatus,
    syncSessionStatusSurface,
    rememberThreadError,
    clearThreadError,
    syncThreadErrorsFromTurns,
    syncThreadErrorSurface,
    rememberSummaryErrors,
    updateThreadRowMeta,
    refreshThreadRowMetadata,
    updateThreadListActivity,
  } = createSessionStatus({
    $,
    t,
    i18n,
    runtime: sessionRuntime,
    refreshWorkbench: () => viewUpdates.request("workbench"),
    threadLastActivityAt,
    projection: createSessionStatusProjection({ active: () => state.active, runtime: sessionRuntime, t }),
    views: {
      status: (root, status) => renderSessionStatus(root, status, { t, escapeHtml }),
      error: (root, error) => renderThreadError(root, error, t),
      row: (row, thread, meta, activity) =>
        renderThreadActivity(row, thread, meta, activity, {
          t,
          formatAge: (timestamp) => formatActivityAge(timestamp, { locale: i18n.locale }),
          titleOf,
          shortPath,
        }),
    },
    onRuntimeChange: () => viewUpdates.request("composerSubmit"),
    state,
    mutations,
  });
  return {
    deriveSessionStatus,
    syncSessionStatusSurface,
    syncThreadErrorSurface,
    sessionRuntime,
    updateThreadListActivity,
    syncThreadErrorsFromTurns,
    refreshThreadRowMetadata,
    rememberSummaryErrors,
    updateThreadRowMeta,
    errorStatus,
    rememberThreadError,
    clearThreadError,
  };
}
export function assembleGoals({
  viewUpdates,
  transportPort,
  $,
  t,
  escapeHtml,
  timingPort,
  activeCreation,
  noticesPort,
  state,
  mutations,
}: GoalOptions): GoalsPort {
  const managed = (id?: string) => id?.startsWith("creation:") ?? false;
  const activeId = () => activeCreation()?.key || state.active?.id;
  async function goalRpc(
    method: "thread/goal/get" | "thread/goal/clear" | "thread/goal/set",
    params: { threadId: string; objective?: string; origin?: string; status?: "active" | "paused" },
  ) {
    if (!managed(params.threadId)) return transportPort.rpc(method, params);
    const domain = activeCreation();
    if (!domain || domain.key !== params.threadId)
      throw new Error(t("workbench.conversationChangedReopenTheQuestionBeforeSubmitting"));
    if (method === "thread/goal/get") return { goal: domain.goal() };
    if (method === "thread/goal/clear") return { goal: await domain.goalCommand({ action: "clear" }) };
    if (method === "thread/goal/set")
      return {
        goal: await domain.goalCommand({
          action: params.objective ? "set" : params.status === "paused" ? "pause" : "resume",
          ...(params.objective ? { objective: params.objective } : {}),
        }),
      };
    throw new Error(t("creation.taskActionFailed"));
  }
  const {
    closeGoalDialog,
    openGoalDialog,
    syncGoalStatusSurface,
    applyGoalStatusEvent,
    clearGoal,
    syncGoalDialogSession,
    loadGoal,
  } = createGoalController({
    $,
    t,
    rpc: goalRpc,
    session: {
      activeId,
      readGoal: (id) => {
        const domain = activeCreation();
        return managed(id) ? (domain?.key === id ? domain?.goal() : null) : state.goals.get(id);
      },
      isManaged: managed,
    },
    timestampSeconds: (...args) => timingPort.timestampSeconds(...args),
    submitGoalCommand,
    addPersistentError: (...args) => noticesPort.addPersistentError(...args),
    toast: (...args) => noticesPort.toast(...args),
    state,
    mutations,
    onChange: (threadId) => viewUpdates.request("goals", threadId),
  });
  async function submitGoalCommand(
    thread: Parameters<GoalsPort["submitGoalCommand"]>[0],
    command: Parameters<GoalsPort["submitGoalCommand"]>[1],
    options: { preserveDraft?: boolean } = {},
  ) {
    const domain = activeCreation();
    if (domain) {
      const { objective, command: intent } = command;
      if (objective) await domain.goalCommand({ action: "set", objective });
      else if (intent === "clear" || intent === "pause" || intent === "resume")
        await domain.goalCommand({ action: intent });
      else if (domain.goal()) openGoalDialog(domain.key);
      else noticesPort.toast(t("creation.createGoal"));
      viewUpdates.request("goals");
      return;
    }
    if (!thread?.id) {
      noticesPort.toast(t("workbench.startATaskFirst"));
      return;
    }
    let result;
    if (command.command === "clear")
      result = await transportPort.rpc("thread/goal/clear", {
        threadId: thread.id,
        origin: "user",
      });
    else if (command.command === "pause" || command.command === "resume")
      result = await transportPort.rpc("thread/goal/set", {
        threadId: thread.id,
        status: command.command === "pause" ? "paused" : "active",
        origin: "user",
      });
    else if (command.objective)
      result = await transportPort.rpc("thread/goal/set", {
        threadId: thread.id,
        objective: command.objective,
        status: "active",
        origin: "user",
      });
    else {
      openGoalDialog(thread.id);
      return;
    }
    if (result?.goal)
      applyGoalStatusEvent("thread/goal/updated", {
        threadId: thread.id,
        goal: result.goal,
      });
    if (command.command === "clear") clearGoal(thread.id);
    if (thread.id === state.active?.id) {
      if (!options.preserveDraft) {
        $("#prompt").value = "";
        viewUpdates.request("composerLayout");
      }
      viewUpdates.request("goals", thread.id);
    }
    noticesPort.toast(t(command.command === "clear" ? "goals.goalCleared" : "goals.goalUpdated"));
  }
  return {
    submitGoalCommand,
    syncGoalDialogSession,
    syncGoalStatusSurface,
    closeGoalDialog,
    clearGoal,
    applyGoalStatusEvent,
    openGoalDialog,
    loadGoal,
  };
}
export function assembleApprovals({
  transportPort,
  turnFramesPort,
  viewUpdates,
  presentation,
  state,
  noticesPort,
  activity,
  viewportPort,
  diffForTurn,
  openReviewPanel,
  mutations,
}: ApprovalOptions): ApprovalsPort {
  const approvalMenuController = createAnchoredMenu();
  const {
    onServerRequest,
    resolveServerRequest,
    restorePendingApprovals,
    clearApprovals,
    hasPendingApproval,
    pendingInteraction,
    pendingCard,
    refreshPendingApprovals,
  } = createApprovals({
    presentation,
    onPendingChange: () => {
      viewUpdates.request("workbench");
      viewUpdates.request("sessionWorkspace");
    },
    approvalMenuController,
    respondToEngine: (requestId: RequestId, result?: unknown, error?: unknown) =>
      transportPort.respondToEngine(requestId, result, error),
    addPersistentError: (message: Parameters<NoticesPort["addPersistentError"]>[0]) =>
      noticesPort.addPersistentError(message),
    timeline: {
      belongsToActiveThread: (params: { threadId?: unknown }) =>
        Boolean(state.active) && (!params.threadId || params.threadId === state.active?.id),
      ensureTurnTimeline: (turnId: string) => turnFramesPort.ensureTurnTimeline(turnId),
      ensureActivity: activity.ensureActivity,
      setApprovalWaiting: activity.setApprovalWaiting,
      scrollBottom: () => viewportPort.scrollBottom(),
    },
    review: { diffForTurn, openReviewPanel },
    state,
    mutations,
  });
  return {
    hasPendingApproval,
    pendingInteraction,
    pendingCard,
    restorePendingApprovals,
    approvalMenuController,
    refreshPendingApprovals,
    onServerRequest,
    clearApprovals,
    resolveServerRequest,
  };
}
export function assembleModels({
  viewUpdates,
  transportPort,
  t,
  escapeHtml,
  workspacePreparation,
  noticesPort,
  state,
  mutations,
}: ModelOptions): ModelsPort {
  let modelPicker: (() => void) | null = null;
  const {
    applyPermissionSelection,
    confirmFullAccessSelection,
    loadModels: loadModelsRaw,
    loadPermissionProfiles: loadPermissionProfilesRaw,
    sessionControlView,
    ...controls
  } = createSessionControls({
    t,
    transport: transportPort,
    escapeHtml,
    notices: noticesPort,
    state,
    mutations,
    openModelPicker: () => {
      if (!modelPicker) return false;
      modelPicker();
      return true;
    },
    catalogScope: () => transportPort.harnessContext(),
    sessionModelContext: (id) => transportPort.sessionModelContext(id),
    onSettingsChanged: () => viewUpdates.request("sessionWorkspace"),
    onModelsLoaded: () => noticesPort.removePersistentError("model-load"),
  });
  function loadModels(options?: Parameters<ModelsPort["loadModels"]>[0]) {
    return workspacePreparation.track("models", loadModelsRaw(options));
  }
  function loadPermissionProfiles() {
    return workspacePreparation.track("permissions", loadPermissionProfilesRaw());
  }
  return {
    ...controls,
    sessionControlView: () => transportPort.harnessControls(sessionControlView()),
    setModelPicker: (open) => {
      modelPicker = open;
    },
    async applyRuntimeModel(sessionId, selection, runtime) {
      if (selection.runtimeId !== runtime.id) throw new Error(t("harness.selectionError"));
      const context = await transportPort.applyHarnessRuntime(sessionId, selection.runtimeId);
      if (transportPort.harnessControls(sessionControlView()).sessionId !== context)
        throw new Error(t("sessionview.sessionChanged"));
      if (!(await loadModels({ attempts: 1 }))) throw new Error(t("errors.couldNotLoadModels"));
      const view = transportPort.harnessControls(sessionControlView());
      if (view.sessionId !== context || view.runtimeId !== selection.runtimeId)
        throw new Error(t("sessionview.sessionChanged"));
      const model = selection.model || defaultRuntimeModel(runtime);
      const choice = view.models.find((entry) => entry.id === model);
      if (!choice) throw new Error(t("errors.couldNotLoadModels"));
      const effort = supportedEffort(
        choice.efforts.map((entry) => entry.id),
        selection.effort,
        choice.defaultEffort,
      );
      controls.applyModelSelection(context, model, effort);
    },
    applyPermissionSelection: (sessionId, mode) => {
      if (!transportPort.harnessManaged()) return applyPermissionSelection(sessionId, mode);
      const apply = () => {
        void transportPort
          .applyHarnessPermission(sessionId, mode)
          .catch((error) => noticesPort.addPersistentError(error));
      };
      if (mode === "full-access") {
        const { runtimeId } = transportPort.harnessControls(sessionControlView());
        confirmFullAccessSelection(() => {
          const view = transportPort.harnessControls(sessionControlView());
          return (
            transportPort.harnessManaged() &&
            view.sessionId === sessionId &&
            view.runtimeId === runtimeId &&
            view.permissions.some((permission) => permission.id === mode && permission.allowed)
          );
        }, apply);
      } else apply();
    },
    loadPermissionProfiles,
    loadModels,
    loadModelsRaw,
    loadPermissionProfilesRaw,
  };
}
