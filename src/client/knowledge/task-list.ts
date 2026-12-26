import { onVisible } from "../core/view-life.js";
import type { KnowledgeTask } from "../../shared/knowledge/tasks.js";
import type { Translate } from "../../shared/i18n/messages.js";
import { AsyncViewState } from "../core/async-view-state.js";
import { knowledgeApi } from "./api.js";
import { KnowledgeTaskDetailView } from "./task-detail.js";
import { renderKnowledgeTaskList } from "./views.js";

interface TaskListFeedback {
  notice(text: string): void;
  report(error: unknown): void;
  automaticReview(): boolean;
}

/** Owns task pagination, selection and the one scheduled refresh for an open panel. */
export class KnowledgeTaskList {
  private readonly reads: AsyncViewState;
  private readonly detail: KnowledgeTaskDetailView;
  private poll?: ReturnType<typeof setTimeout>;
  private polls = 0;
  private tasks: KnowledgeTask[] = [];
  private selectedTask = "";
  private selection = 0;
  private listSignature = "";
  private pageIndex = 0;
  private cursors: (string | undefined)[] = [undefined];
  private nextCursor: string | null = null;
  private pageLoading = false;

  constructor(
    private readonly host: HTMLElement,
    private readonly project: string,
    private readonly t: Translate,
    private readonly signal: AbortSignal,
    private readonly feedback: TaskListFeedback,
  ) {
    this.reads = new AsyncViewState(signal);
    this.detail = new KnowledgeTaskDetailView(
      this.get("[data-knowledge-detail]"),
      t,
      signal,
      (task) => this.merge(task),
      feedback.report,
    );
    this.get<HTMLButtonElement>("[data-knowledge-newer]").onclick = () => this.go(-1);
    this.get<HTMLButtonElement>("[data-knowledge-older]").onclick = () => this.go(1);
    this.get<HTMLButtonElement>('[data-knowledge-action="refresh"]').onclick = () => {
      this.polls = 0;
      void this.refresh("detail");
    };
    onVisible(
      () => {
        this.polls = 0;
        void this.refresh();
      },
      3000,
      signal,
      () => clearTimeout(this.poll),
    );
    signal.addEventListener(
      "abort",
      () => {
        clearTimeout(this.poll);
        this.reads.cancel();
      },
      { once: true },
    );
  }

  private get<T extends HTMLElement = HTMLElement>(selector: string) {
    return this.host.querySelector<T>(selector)!;
  }

  private controls() {
    this.get("[data-knowledge-pages]").hidden = this.pageIndex === 0 && !this.nextCursor;
    this.get<HTMLButtonElement>("[data-knowledge-newer]").disabled = this.pageLoading || this.pageIndex === 0;
    this.get<HTMLButtonElement>("[data-knowledge-older]").disabled = this.pageLoading || !this.nextCursor;
  }

  private draw(selectCurrent = true) {
    const signature = JSON.stringify([this.tasks, this.selectedTask]);
    if (signature === this.listSignature) return;
    this.listSignature = signature;
    renderKnowledgeTaskList(this.get("[data-knowledge-tasks]"), this.tasks, this.selectedTask, this.t);
    for (const button of this.host.querySelectorAll<HTMLButtonElement>("[data-knowledge-task]")) {
      button.onclick = () => {
        const task = this.tasks.find(({ id }) => id === button.dataset.knowledgeTask);
        if (!task) return;
        const selection = ++this.selection;
        this.selectedTask = task.id;
        this.draw(false);
        void this.detail
          .select(task)
          .then(() => {
            if (selection === this.selection) this.reveal(task.id);
          })
          .catch(this.feedback.report);
      };
    }
    const current = this.tasks.find(({ id }) => id === this.selectedTask);
    if (current && selectCurrent) void this.detail.select(current).catch(this.feedback.report);
  }

  private reveal(id: string) {
    if (
      this.signal.aborted ||
      this.selectedTask !== id ||
      this.get("[data-knowledge-task-view]").hidden ||
      !matchMedia("(max-width: 700px)").matches
    )
      return;
    const detail = this.get("[data-knowledge-detail]");
    detail.scrollIntoView({ block: "start" });
    detail.focus({ preventScroll: true });
  }

  private invalidate() {
    this.reads.cancel();
    this.pageLoading = false;
    this.controls();
  }

  accepted(task: KnowledgeTask) {
    if (this.signal.aborted) return;
    this.pageIndex = 0;
    this.cursors = [undefined];
    this.nextCursor = null;
    this.selection++;
    this.selectedTask = task.id;
    this.merge(task);
  }

  private merge(task: KnowledgeTask) {
    if (this.signal.aborted) return;
    this.invalidate();
    this.tasks = [task, ...this.tasks.filter((other) => other.id !== task.id)]
      .sort((a, b) => b.createdAt - a.createdAt || b.id.localeCompare(a.id))
      .slice(0, 50);
    this.selectedTask ||= task.id;
    this.draw();
    this.schedule();
  }

  schedule() {
    clearTimeout(this.poll);
    if (document.hidden || this.signal.aborted || this.polls >= 400) return;
    const working = this.tasks.some(
      (task) =>
        ["queued", "running", "committing"].includes(task.state) ||
        (task.state === "review" &&
          !task.manualReviewRequired &&
          this.feedback.automaticReview() &&
          (!task.automaticReview || task.automaticReview.state === "running")),
    );
    this.poll = setTimeout(
      () => {
        if (document.hidden) return;
        this.polls++;
        void this.refresh();
      },
      working ? 1500 : 8000,
    );
  }

  async refresh(focus?: "list" | "detail") {
    if (this.signal.aborted) return;
    clearTimeout(this.poll);
    const read = this.reads.start();
    this.pageLoading = true;
    this.controls();
    try {
      const response = await knowledgeApi.list(this.project, read.signal, this.cursors[this.pageIndex]);
      if (!read.isCurrent()) return;
      this.tasks = response.tasks;
      this.nextCursor = response.nextCursor ?? null;
      this.selectedTask ||= this.tasks[0]?.id ?? "";
      this.draw();
      this.schedule();
    } catch (error) {
      if (read.isCurrent()) this.feedback.report(error);
    } finally {
      if (read.isCurrent()) {
        this.pageLoading = false;
        this.controls();
        this.restoreFocus(focus);
      }
    }
  }

  private restoreFocus(focus: "list" | "detail" | undefined) {
    if (focus === "list") {
      this.get("[data-knowledge-tasks]").scrollTop = 0;
      this.host.querySelector<HTMLButtonElement>('[data-knowledge-task][aria-pressed="true"]')?.focus({
        preventScroll: true,
      });
    } else if (focus === "detail") {
      const task = this.tasks.find(({ id }) => id === this.selectedTask);
      if (task) void this.detail.select(task, true).catch(this.feedback.report);
    }
  }

  private go(direction: -1 | 1) {
    if (this.pageLoading || (direction === -1 && this.pageIndex === 0) || (direction === 1 && !this.nextCursor)) return;
    if (!this.detail.canNavigate) return this.feedback.notice(this.t("knowledge.finishTaskAction"));
    if (direction === 1 && this.nextCursor)
      this.cursors = [...this.cursors.slice(0, this.pageIndex + 1), this.nextCursor];
    this.pageIndex += direction;
    this.selection++;
    this.selectedTask = "";
    this.detail.clear();
    this.listSignature = "";
    this.get("[data-knowledge-tasks]").textContent = this.t("knowledge.loading");
    this.feedback.notice("");
    void this.refresh("list");
  }
}
