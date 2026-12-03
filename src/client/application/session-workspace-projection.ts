import { harnessId } from "../../shared/engine/session-reference.js";
import type { ActiveCreationSession, SessionWorkspaceView } from "../contracts/session-workspace.js";
import { sessionUsageView } from "../ui/session-usage.js";
import type { FeatureOptions } from "./ports.js";

type SessionWorkspaceProjectionOptions = FeatureOptions<
  "state" | "t",
  "models" | "status" | "approvals" | "projects" | "timing",
  "sessionWorkspace"
> & { creation: ActiveCreationSession };

export function createSessionWorkspaceProjection(options: SessionWorkspaceProjectionOptions) {
  const { state, t, creation, modelsPort, statusPort, approvalsPort, projectsPort, timingPort } = options;
  function pendingQuestion() {
    return (
      [...state.items.values()].find((element) => element.matches('[data-async-question-card][data-status="open"]')) ||
      null
    );
  }
  function read(): SessionWorkspaceView {
    const domain = creation();
    if (domain) return domain.read();
    const active = state.active,
      id = active?.id || "";
    const baseStatus = statusPort.deriveSessionStatus();
    const pending = id ? approvalsPort.pendingInteraction(id) || (pendingQuestion() ? "question" : null) : null;
    const status = pending
      ? {
          state: pending,
          label: t(pending === "approval" ? "sessionview.approvalNeeded" : "sessionview.answerNeeded"),
          detail: "",
          icon: pending === "approval" ? "shield" : "messageSquare",
        }
      : baseStatus;
    const last = active?.turns?.at(-1);
    const turnId = statusPort.sessionRuntime.activeTurnId(active) || last?.id;
    const turn = active?.turns?.find((turn) => turn.id === turnId);
    const timing = turnId ? state.turnTimings.get(turnId) : undefined;
    const duration = timingPort.turnDurationMs(turn);
    const elapsedMs =
      typeof duration === "number" && Number.isFinite(duration) && duration >= 0
        ? duration
        : timing?.started
          ? Math.max(0, ((timing.completed || Date.now() / 1000) - timing.started) * 1000)
          : null;
    const controls = modelsPort.sessionControlView();
    const model = controls.models.find((model) => model.id === controls.model);
    const goal = id ? state.goals.get(id) : undefined;
    return {
      id,
      title: active?.name || active?.preview || "",
      cwd: active?.projectless ? "" : active?.cwd || "",
      ...projectsPort.businessProjects.sessionProject(id),
      memoryPrivate: active?.memoryPrivate,
      status,
      elapsedMs,
      usage: sessionUsageView(id ? state.tokenUsage.get(id) : undefined, !!harnessId(id)),
      hasGoal: Boolean(id && state.goals.has(id)),
      goal: goal ? { id: goal.goalId, status: goal.status } : null,
      modelLabel: model?.label || t("workbench.modelUnavailable"),
      effortLabel: modelsPort.reasoningLabel(controls.effort),
      permissionLabel: controls.permissions.find((option) => option.id === controls.permission)?.label || "",
    };
  }
  return { read, pendingQuestion };
}
