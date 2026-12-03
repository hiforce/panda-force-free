import type { CreationTaskDetail } from "../../shared/creation/contracts.js";
import type { EngineItem } from "../../shared/engine/types.js";
import type { MessageId, Translate } from "../../shared/i18n/messages.js";
import type { CreationCards } from "./cards.js";
import type { CreationWorkspaceBridge } from "./session-port.js";
import { errorText, localizeText, setOpaqueText } from "../i18n/index.js";
import { creationActive } from "./activity.js";
import { CreationApiError } from "./api.js";
import { creationRoundItems } from "./session-projection.js";

interface RecoveryActions {
  task?: CreationTaskDetail;
  sending: boolean;
  goal?: { busy: boolean; retry(): Promise<unknown> };
  submit?: () => Promise<void>;
  current(): boolean;
  repaint(): void;
}

/** This view owns render signatures and DOM ordering; task and command state stay in the page model. */
export class CreationSessionPresenter {
  private readonly rendered = new Map<string, string>();
  readonly notice: HTMLParagraphElement;
  constructor(
    private readonly bridge: Pick<CreationWorkspaceBridge, "render" | "preserve">,
    private readonly status: HTMLElement,
    private readonly t: Translate,
  ) {
    this.notice = status.ownerDocument.createElement("p");
    this.notice.className = "creation-session-notice";
    this.notice.setAttribute("role", "status");
  }
  resetNotice() {
    this.notice.classList.remove("sr-only");
    setOpaqueText(this.notice, "");
  }
  showReadPhase(phase: "loading" | "refreshing") {
    localizeText(this.notice, phase === "loading" ? "creation.detailLoading" : "creation.detailRefreshing", {}, this.t);
    this.notice.dataset.phase = phase;
  }
  showReadFailure(error: unknown, retry: () => void) {
    this.notice.classList.remove("sr-only");
    this.notice.dataset.phase = "error";
    this.notice.textContent = this.errorMessage(error, "creation.activityLoadFailed");
    this.notice.append(" ", this.retryButton("common.retry", retry));
  }
  renderRecovery(actions: RecoveryActions) {
    const { sending, task, goal, submit, current, repaint } = actions;
    this.notice.classList.toggle("sr-only", sending);
    if (sending) {
      if (this.notice.dataset.phase !== "sending") {
        this.notice.dataset.phase = "sending";
        localizeText(this.notice, "creation.creating", {}, this.t);
      }
      return;
    }
    setOpaqueText(this.notice, "");
    this.notice.dataset.phase = submit ? "pending" : "idle";
    const began =
      task?.progress.findLast((event) => event.generation === task.generation && event.stage === "started")?.at ??
      task?.createdAt;
    if (task && began && creationActive(task) && !task.question && !submit && Date.now() - began >= 60000)
      localizeText(this.notice, "creation.longRunningHint", {}, this.t);
    const retry = (work: () => Promise<unknown>) => () => {
      if (!current()) return;
      void work().catch((error: unknown) => {
        if (!current()) return;
        repaint();
        this.notice.append(" ", this.errorMessage(error, "creation.taskActionFailed"));
      });
    };
    if (goal) {
      localizeText(this.notice, "creation.goalPending", {}, this.t);
      const button = this.retryButton("common.retry", retry(goal.retry));
      button.disabled = goal.busy;
      this.notice.append(" ", button);
    }
    if (submit) {
      localizeText(this.notice, "creation.pendingSubmission", {}, this.t);
      this.notice.append(" ", this.retryButton("creation.retrySubmission", retry(submit)));
    }
  }
  private retryButton(label: MessageId, retry: () => void) {
    const button = this.notice.ownerDocument.createElement("button");
    button.type = "button";
    button.className = "session-text-button";
    localizeText(button, label, {}, this.t);
    button.onclick = retry;
    return button;
  }
  private errorMessage(error: unknown, fallback: MessageId) {
    return errorText(error instanceof CreationApiError ? error.payload : null, this.t, fallback);
  }
  clear() {
    this.rendered.clear();
  }
  render(task: CreationTaskDetail, rounds: CreationTaskDetail[], cards?: Pick<CreationCards, "render">) {
    this.bridge.preserve(() => {
      for (const round of rounds) {
        const turn = "creation-" + round.id;
        const projected = creationRoundItems(round, this.t),
          entries = projected.entries;
        this.message(projected.request, turn);
        for (const entry of entries) this.message(entry.item, turn);
        const stream = document.querySelector<HTMLElement>(`[data-turn-id="${CSS.escape(turn)}"] .turn-event-stream`);
        if (stream)
          for (const [index, entry] of entries.filter(({ item }) => item.phase !== "final_answer").entries()) {
            const node = document.querySelector<HTMLElement>(
                `#conversation [data-item-id="${CSS.escape(String(entry.item.id))}"]`,
              ),
              before = stream.children[index] || null;
            if (node?.parentElement === stream && before !== node) stream.insertBefore(node, before);
          }
      }
      const root = document.querySelector<HTMLElement>("#conversation")!;
      let anchor: ChildNode = this.notice;
      for (const round of rounds) {
        const turn = "creation-" + round.id;
        for (const node of [
          root.querySelector(`[data-item-id="${CSS.escape(turn + "-request")}"]`),
          root.querySelector(`[data-turn-id="${CSS.escape(turn)}"]`),
        ]) {
          if (!node || node.parentNode !== root) continue;
          if (anchor.nextSibling !== node) root.insertBefore(node, anchor.nextSibling);
          anchor = node;
        }
      }
      this.status.hidden = task.state === "replied";
      if (!this.status.hidden) cards?.render([task]);
      // Reappending an already mounted status would blur a focused answer field.
      if (root.lastChild !== this.status) root.append(this.status);
    });
  }
  private message(item: EngineItem, turn: string) {
    const signature = JSON.stringify(item);
    if (this.rendered.get(String(item.id)) === signature) return;
    this.rendered.set(String(item.id), signature);
    this.bridge.render(item, turn);
  }
}
