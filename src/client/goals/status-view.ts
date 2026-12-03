import type { Goal } from "../../shared/engine/types.js";
import type { MessageId, Translate } from "../../shared/i18n/messages.js";
import { escapeHtml } from "../../shared/html.js";
import type { DomLookup } from "../contracts/platform.js";
import { codexIcon } from "../core/codex-icons.js";
import { closestElement, findElement, requireElement } from "../core/dom.js";
import { localizeAttribute, localizeText, setMessageHtml, setOpaqueAttribute } from "../i18n/index.js";

const goalStatusMessages: Readonly<Record<string, MessageId>> = {
  draft: "creation.createGoal",
  active: "common.goalInProgress",
  paused: "common.goalPaused",
  blocked: "common.goalBlocked",
  usage_limited: "common.goalUsageLimited",
  budget_limited: "common.goalBudgetLimited",
  completed: "common.goalCompleted",
  failed: "common.goalFailed",
};

export function goalStatusMessage(status: string): MessageId {
  return Object.hasOwn(goalStatusMessages, status) ? goalStatusMessages[status]! : "common.goalInProgress";
}

export const resumableGoal = (goal: Goal | null | undefined) => goal && ["paused", "blocked"].includes(goal.status);

export function renderGoalDialogActions(
  $: DomLookup,
  t: Translate,
  {
    goal,
    managed,
    persisted,
    pending,
  }: {
    goal: Goal | null | undefined;
    managed: boolean;
    persisted: boolean;
    pending: boolean;
  },
) {
  const button = $("#resumeGoalDialog");
  button.hidden = !resumableGoal(goal);
  button.disabled = pending;
  button.setAttribute("aria-busy", String(pending));
  $("#goalDialogPlayback").hidden = !persisted;
  $("#pauseGoalDialog").hidden = goal?.status !== "active";
  $("#pauseGoalDialog").disabled = pending;
  $("#clearGoalDialog").disabled = pending;
  if (managed && goal) localizeText($("#goalDialogStatus"), goalStatusMessage(goal.status), undefined, t);
}

export function goalProgressText(progress: Goal["progress"]) {
  if (!progress || typeof progress !== "object") return "";
  const completed = Number(progress.completed),
    total = Number(progress.total),
    percent = Number(progress.percent);
  if (Number.isFinite(completed) && Number.isFinite(total) && total > 0) return `${Math.max(0, completed)}/${total}`;
  if (Number.isFinite(percent)) return `${Math.max(0, Math.min(100, percent))}%`;
  return "";
}

/** The status surface owns its menu and labels. Commands retain the caller's session binding. */
export function renderGoalStatus(
  root: HTMLElement,
  goal: Goal | null | undefined,
  t: Translate,
  {
    pending,
    open,
    resume,
    commandGoal,
  }: {
    pending: boolean;
    open(opener: HTMLElement): void;
    resume(): void;
    commandGoal(command: "resume" | "clear"): void;
  },
) {
  if (!goal) {
    root.hidden = true;
    root.replaceChildren();
    root.removeAttribute("data-state");
    root.removeAttribute("data-goal-id");
    return;
  }
  const icons: Record<string, string> = {
      active: "loaderCircle",
      paused: "pause",
      blocked: "triangleAlert",
      usage_limited: "triangleAlert",
      budget_limited: "triangleAlert",
      completed: "check",
      failed: "triangleAlert",
    },
    label = t(goalStatusMessage(goal.status)),
    progress = goalProgressText(goal.progress);
  root.hidden = false;
  root.dataset.state = goal.status;
  root.dataset.goalId = goal.goalId;
  root.setAttribute("aria-label", `${t("goals.goalStatus")}: ${label}${progress ? ` — ${progress}` : ""}`);
  setOpaqueAttribute(root, "title", `${label}${progress ? ` · ${progress}` : ""}`);
  setMessageHtml(
    root,
    `<span class="goal-status-icon" aria-hidden="true">${codexIcon(icons[goal.status] || icons.active)}</span><span class="goal-status-copy">${escapeHtml(label)}</span>${progress ? `<span class="goal-status-progress">${escapeHtml(progress)}</span>` : ""}${resumableGoal(goal) ? `<button type="button" class="goal-status-resume" aria-label="${escapeHtml(t("common.resumeGoal"))}" title="${escapeHtml(t("common.resumeGoal"))}" ${pending ? 'disabled aria-busy="true"' : ""}>${codexIcon("play")}</button>` : ""}<button type="button" class="goal-status-toggle" aria-haspopup="dialog" aria-controls="goalDialog">${t("goals.showGoalDetails")}</button>`,
  );
  const resumeButton = findElement(".goal-status-resume", root);
  if (resumeButton)
    resumeButton.onclick = (event) => {
      event.stopPropagation();
      resume();
    };
  const toggle = requireElement(".goal-status-toggle", root);
  toggle.onclick = (event) => {
    event.stopPropagation();
    open(toggle);
  };
  root.onclick = (event) => {
    if (
      !resumableGoal(goal) ||
      closestElement(".goal-status-toggle", event.target) ||
      closestElement(".goal-status-menu", event.target)
    )
      return;
    const existing = findElement(".goal-status-menu", root);
    if (existing) {
      existing.remove();
      return;
    }
    const menu = document.createElement("div");
    menu.className = "goal-status-menu";
    menu.setAttribute("role", "menu");
    localizeAttribute(menu, "aria-label", "goals.goalActions", undefined, t);
    for (const [command, labelKey] of [
      ["resume", "common.resumeGoal"],
      ["clear", "common.clearGoal"],
    ] as const) {
      const button = document.createElement("button");
      button.type = "button";
      button.setAttribute("role", "menuitem");
      localizeText(button, labelKey, undefined, t);
      button.onclick = () => {
        menu.remove();
        commandGoal(command);
      };
      menu.append(button);
    }
    root.append(menu);
    findElement("button", menu)?.focus();
  };
}
