import { errorMessage } from "../../shared/errors.js";
import type { Translate } from "../../shared/i18n/messages.js";
import type { Goal } from "../../shared/engine/types.js";
import type { DomLookup } from "../contracts/platform.js";
import type { GoalsPort, NoticesPort } from "../contracts/features.js";
import type { StateReader, StateWriter } from "../contracts/ownership.js";
import { localizeAttribute, localizeText, setOpaqueText } from "../i18n/index.js";
import {
  goalProgressText,
  goalStatusMessage,
  renderGoalDialogActions,
  renderGoalStatus,
  resumableGoal,
} from "./status-view.js";
import { ModalDialog } from "../ui/modal-dialog.js";
import { createGoalLoader } from "./loader.js";
import { applyGoalEngineEvent } from "./events.js";

interface GoalControllerOptions {
  $: DomLookup;
  t: Translate;
  state: StateReader<"goals">;
  mutations: StateWriter<"goals">;
  rpc(
    method: "thread/goal/get" | "thread/goal/clear" | "thread/goal/set",
    params: { threadId: string; objective?: string; origin?: string; status?: "active" | "paused" },
  ): Promise<{ goal?: unknown } | undefined>;
  timestampSeconds(value: unknown): number | null;
  submitGoalCommand: GoalsPort["submitGoalCommand"];
  addPersistentError: NoticesPort["addPersistentError"];
  toast: NoticesPort["toast"];
  onChange(id: string | undefined): void;
  session?: {
    activeId(): string | undefined;
    readGoal(id: string): Goal | null | undefined;
    isManaged(id?: string): boolean;
  };
}

function goalDialogFocus(opener: Element | null, threadId: string, activeId: () => string | undefined) {
  const selector = "#goalStatus button.goal-status-toggle";
  const statusOpener = opener?.matches(selector);
  return () => {
    if (activeId() !== threadId) return null;
    return statusOpener ? document.querySelector(selector) : opener;
  };
}

// Goal dialog identity, event ordering and focus restoration stay together.
export function createGoalController({
  $,
  t,
  state,
  rpc,
  timestampSeconds,
  submitGoalCommand,
  addPersistentError,
  toast,
  mutations,
  onChange,
  session = {
    activeId: () => state.active?.id,
    readGoal: (id) => state.goals.get(id),
    isManaged: () => false,
  },
}: GoalControllerOptions) {
  const { activeId, readGoal, isManaged } = session;
  const loader = createGoalLoader({ rpc, apply: applyGoalStatusEvent, clear: clearGoal });
  const pendingActions = new Set<string>();
  const modal = new ModalDialog($("#goalDialog"));
  let goalDialogThreadId = "",
    goalDialogGoalId = "",
    goalDialogDraft: Goal | null = null;
  const closeGoalDialog = () => modal.close();
  const dialogGoal = (id: string) => readGoal(id) || (goalDialogThreadId === id ? goalDialogDraft : null);
  function syncGoalActions() {
    const threadId = goalDialogThreadId;
    renderGoalDialogActions($, t, {
      goal: threadId ? dialogGoal(threadId) : null,
      managed: isManaged(threadId),
      persisted: !!readGoal(threadId),
      pending: pendingActions.has(threadId),
    });
  }
  function setResumePending(threadId: string, pending: boolean) {
    if (activeId() !== threadId) return;
    const button = $("#goalStatus").querySelector<HTMLButtonElement>("button.goal-status-resume");
    if (!button) return;
    button.disabled = pending;
    button.setAttribute("aria-busy", String(pending));
  }
  async function resumeGoal(threadId: string) {
    const thread = state.active,
      goal = readGoal(threadId);
    if (activeId() !== threadId || !resumableGoal(goal) || pendingActions.has(threadId)) return;
    pendingActions.add(threadId);
    if (goalDialogThreadId === threadId) $("#goalDialogError").hidden = true;
    syncGoalActions();
    setResumePending(threadId, true);
    try {
      await submitGoalCommand(thread, { command: "resume" }, { preserveDraft: true });
    } catch (error) {
      if (goalDialogThreadId === threadId) {
        setOpaqueText($("#goalDialogError"), errorMessage(error));
        $("#goalDialogError").hidden = false;
      } else addPersistentError(errorMessage(error));
    } finally {
      pendingActions.delete(threadId);
      syncGoalActions();
      setResumePending(threadId, false);
    }
  }
  function openGoalDialog(threadId = activeId(), draft: Goal | null = null, returnFocus = document.activeElement) {
    const goal = threadId && (readGoal(threadId) || (isManaged(threadId) ? draft : null));
    if (!threadId || !goal) return;
    goalDialogThreadId = threadId;
    goalDialogGoalId = goal.goalId;
    goalDialogDraft = draft;
    localizeText($("#goalDialogStatus"), goalStatusMessage(goal.status), undefined, t);
    $("#goalDialogObjective").value = goal.objective || "";
    $("#goalDialogObjective").maxLength = isManaged(threadId) ? 16000 : 4000;
    $("#goalDialogObjective").setCustomValidity("");
    setOpaqueText(
      $("#goalDialogDetail"),
      [goal.detail || goal.message, goalProgressText(goal.progress)].filter(Boolean).join(" · "),
    );
    $("#goalDialogError").hidden = true;
    syncGoalActions();
    localizeAttribute($("#goalDialogObjective"), "aria-label", "goals.goalObjective", undefined, t);
    modal.show({
      returnFocus: goalDialogFocus(returnFocus, threadId, activeId),
      initialFocus: $("#goalDialogObjective"),
    });
  }
  async function saveGoalDialog() {
    const threadId = goalDialogThreadId,
      goalId = goalDialogGoalId,
      goal = dialogGoal(threadId),
      input = $("#goalDialogObjective"),
      objective = input.value.trim(),
      button = $("#saveGoalDialog");
    if (button.disabled || pendingActions.has(threadId) || !goal || goal.goalId !== goalId) return;
    if (!objective) {
      input.setCustomValidity(t("goals.goalObjectiveCannotBeEmpty"));
      input.reportValidity();
      return;
    }
    input.setCustomValidity("");
    $("#goalDialogError").hidden = true;
    button.disabled = true;
    pendingActions.add(threadId);
    syncGoalActions();
    localizeText(button, "goals.saving", undefined, t);
    try {
      const result = await rpc("thread/goal/set", {
        threadId,
        objective,
        origin: "user",
      });
      if (result?.goal)
        applyGoalStatusEvent("thread/goal/updated", {
          threadId,
          goal: result.goal,
        });
      if (goalDialogThreadId === threadId && goalDialogGoalId === goalId) closeGoalDialog();
      toast(t("goals.goalUpdated"));
    } catch (error) {
      if (goalDialogThreadId === threadId) {
        setOpaqueText($("#goalDialogError"), errorMessage(error));
        $("#goalDialogError").hidden = false;
      }
    } finally {
      pendingActions.delete(threadId);
      syncGoalActions();
      button.disabled = false;
      localizeText(button, "common.save", undefined, t);
    }
  }
  function syncGoalStatusSurface(threadId = activeId()) {
    if (isManaged(activeId())) threadId = activeId();
    const root = $("#goalStatus");
    if (!root) return;
    const goal = threadId && readGoal(threadId);
    renderGoalStatus(root, goal || null, t, {
      pending: !!threadId && pendingActions.has(threadId),
      open: (opener) => openGoalDialog(threadId, null, opener),
      resume: () => {
        if (threadId) void resumeGoal(threadId);
      },
      commandGoal: (command) =>
        void submitGoalCommand(state.active, { command }, { preserveDraft: true }).catch((error) =>
          addPersistentError(errorMessage(error)),
        ),
    });
  }
  function applyGoalStatusEvent(method: string, payload: Record<string, unknown> = {}) {
    const threadId = typeof payload.threadId === "string" && payload.threadId ? payload.threadId : state.active?.id;
    if (!threadId) return;
    if (isManaged(threadId)) {
      if (threadId === activeId()) onChange(threadId);
      return;
    }
    const next = applyGoalEngineEvent(method, payload, threadId, readGoal(threadId), timestampSeconds);
    if (!next) return;
    mutations.collection("goals").set(threadId, next);
    loader.changed(threadId);
    if (goalDialogThreadId === threadId) {
      if (goalDialogGoalId === "default") goalDialogGoalId = next.goalId;
      localizeText($("#goalDialogStatus"), goalStatusMessage(next.status), undefined, t);
      syncGoalActions();
    }
    if (threadId === state.active?.id) onChange(threadId);
  }
  $("#resumeGoalDialog").onclick = () => void resumeGoal(goalDialogThreadId);
  async function changeGoal(command: "pause" | "clear") {
    const threadId = goalDialogThreadId;
    if (!threadId || activeId() !== threadId || pendingActions.has(threadId)) return;
    pendingActions.add(threadId);
    syncGoalActions();
    $("#goalDialogError").hidden = true;
    try {
      await submitGoalCommand(state.active, { command }, { preserveDraft: true });
      if (command === "clear" && goalDialogThreadId === threadId) closeGoalDialog();
      else if (goalDialogThreadId === threadId) {
        localizeText($("#goalDialogStatus"), "common.goalPaused", undefined, t);
      }
    } catch (error) {
      if (goalDialogThreadId === threadId) {
        setOpaqueText($("#goalDialogError"), errorMessage(error));
        $("#goalDialogError").hidden = false;
      }
    } finally {
      pendingActions.delete(threadId);
      syncGoalActions();
    }
  }
  $("#pauseGoalDialog").onclick = () => void changeGoal("pause");
  $("#clearGoalDialog").onclick = () => void changeGoal("clear");
  $("#closeGoalDialog").onclick = closeGoalDialog;
  $("#cancelGoalDialog").onclick = closeGoalDialog;
  $("#goalDialogObjective").oninput = () => $("#goalDialogObjective").setCustomValidity("");
  modal.element.addEventListener("close", () => {
    if (modal.element.open) return;
    goalDialogThreadId = "";
    goalDialogGoalId = "";
    goalDialogDraft = null;
    modal.restoreFocus({ preventScroll: false });
  });
  modal.dismissBackdrop(closeGoalDialog, { bubble: true });
  modal.element.onsubmit = (event) => {
    event.preventDefault();
    saveGoalDialog();
  };
  function clearGoal(threadId: string) {
    loader.changed(threadId);
    if (!isManaged(threadId)) mutations.collection("goals").delete(threadId);
    if (threadId === goalDialogThreadId) closeGoalDialog();
    onChange(activeId());
  }
  function syncGoalDialogSession() {
    if (modal.element.open && goalDialogThreadId !== activeId()) closeGoalDialog();
  }
  return {
    closeGoalDialog,
    openGoalDialog,
    syncGoalStatusSurface,
    applyGoalStatusEvent,
    clearGoal,
    syncGoalDialogSession,
    loadGoal: (threadId: string) => loader.load(threadId),
  };
}
