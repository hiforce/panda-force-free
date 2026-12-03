import type { MessageId, Translate } from "../../shared/i18n/messages.js";
import { escapeHtml } from "../../shared/html.js";
import type { I18nRuntime } from "../contracts/platform.js";
import type { SessionWorkspaceView } from "../contracts/session-workspace.js";
import { codexIcon } from "../core/codex-icons.js";
import { requireElement } from "../core/dom.js";
import { setMessageHtml, setOpaqueText } from "../i18n/index.js";
import { renderSessionUsage } from "./usage-view.js";

const statusHints: Partial<Record<string, MessageId>> = {
  running: "sessionview.runningHint",
  completed: "sessionview.completedHint",
  approval: "sessionview.approvalHint",
  question: "sessionview.questionHint",
};

/** Keeps execution, elapsed time, goal disclosure and usage in one presentation. */
export class SessionWorkspaceOverview {
  private clock = 0;
  private clockOwner = "";
  private executionSignature = "";
  private goalKey = "";
  private goalState = "";

  constructor(
    private readonly t: Translate,
    private readonly i18n: I18nRuntime,
    private readonly read: () => SessionWorkspaceView,
  ) {}

  render(view: SessionWorkspaceView) {
    this.renderExecution(view.status);
    this.renderGoal(view);
    this.renderElapsed(view);
    if (view.status?.state === "running" && !document.hidden) {
      if (this.clockOwner !== view.id) this.stopClock();
      this.clockOwner = view.id;
      if (!this.clock) this.clock = window.setInterval(() => this.tick(), 1000);
    } else this.stopClock();
    const { total } = view.usage;
    setOpaqueText(
      requireElement("#sessionMobileTokens"),
      total === null ? "—" : this.i18n.format.number(total, { notation: "compact", maximumFractionDigits: 1 }),
    );
    renderSessionUsage(requireElement("#sessionUsageView"), view.usage, this.i18n, { compact: true });
    if (requireElement("#sessionUsageDialog").open) this.renderUsageDialog(view);
  }

  renderUsageDialog(view: SessionWorkspaceView) {
    renderSessionUsage(requireElement("#sessionUsageDialogContent"), view.usage, this.i18n);
  }

  stopClock() {
    window.clearInterval(this.clock);
    this.clock = 0;
    this.clockOwner = "";
  }

  private renderExecution(status: SessionWorkspaceView["status"]) {
    const signature = JSON.stringify([status, this.i18n.locale]);
    const state = status?.state || "idle";
    if (signature !== this.executionSignature) {
      this.executionSignature = signature;
      const label = status?.label || this.t("sessions.notStarted");
      const slot = requireElement("#sessionExecutionSlot");
      slot.dataset.state = state;
      setMessageHtml(
        slot,
        `<span class="session-execution-pill">${codexIcon(status?.icon || "info")}<span>${escapeHtml(label)}</span></span>`,
      );
      setOpaqueText(requireElement("#sessionMobileStatus"), label);
      requireElement("#sessionMobileStatusDot").dataset.state = state;
    }
    setOpaqueText(
      requireElement("#sessionExecutionHint"),
      status?.detail || this.t(statusHints[state] ?? "sessionview.idleHint"),
    );
    requireElement("#sessionPendingAction").hidden = state !== "approval" && state !== "question";
  }

  private renderGoal(view: SessionWorkspaceView) {
    const plan = requireElement("#sessionGoalPlan");
    const key = JSON.stringify([view.id, view.goal?.id ?? ""]);
    const state = view.goal?.status ?? "";
    plan.hidden = !view.hasGoal;
    if (key !== this.goalKey) plan.open = state === "active";
    else if (state === "active" && this.goalState !== "active") plan.open = true;
    this.goalKey = key;
    this.goalState = state;
  }

  private renderElapsed(view: SessionWorkspaceView) {
    const elapsed = view.elapsedMs === null ? "" : this.i18n.format.duration(view.elapsedMs);
    setOpaqueText(requireElement("#sessionElapsed"), elapsed);
    setOpaqueText(requireElement("#sessionMobileElapsed"), elapsed ? `· ${elapsed}` : "");
  }

  private tick() {
    const view = this.read();
    if (view.id !== this.clockOwner || view.status?.state !== "running" || document.hidden) {
      this.stopClock();
      return;
    }
    this.renderElapsed(view);
  }
}
