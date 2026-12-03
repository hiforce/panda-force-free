import type { CreationArtifact, CreationTaskView } from "../../shared/creation/contracts.js";
import type { Translate } from "../../shared/i18n/messages.js";
import type { creationApiFor } from "./api.js";
import { CreationCards } from "./cards.js";
import { CreationTaskRefresh } from "./panel-refresh.js";

interface TaskPanelPorts {
  api: ReturnType<typeof creationApiFor>;
  project: string;
  direct: boolean;
  revealHistory: boolean;
  current(): boolean;
  open(artifact: CreationArtifact): void;
  report(error: unknown): void;
}

/** One mounted history owns its cards, refresh loop and selected task in direct progress mode. */
export class CreationPanelTasks {
  private tasks: CreationTaskView[] = [];
  private focusedTask = "";
  private revealHistory: boolean;
  private readonly history: HTMLElement;
  private readonly cards: CreationCards;
  private readonly refresh: CreationTaskRefresh;

  constructor(
    host: HTMLElement,
    t: Translate,
    private readonly port: TaskPanelPorts,
  ) {
    this.history = host.querySelector(".creation-history")!;
    this.revealHistory = port.revealHistory;
    if (port.direct) this.history.hidden = true;
    this.cards = new CreationCards(
      host.querySelector("[data-creation-tasks]")!,
      t,
      (task) => this.merge(task),
      port.open,
      port.report,
      port.api,
    );
    this.refresh = new CreationTaskRefresh({
      load: (signal) => this.load(signal),
      show: (tasks) => this.show(tasks),
      report: port.report,
      delay: () =>
        document.visibilityState === "hidden"
          ? 10000
          : this.tasks.some((task) => ["queued", "running", "committing"].includes(task.state))
            ? 1000
            : 5000,
    });
    host.querySelector<HTMLButtonElement>("[data-creation-refresh]")!.onclick = () => this.start();
  }

  start() {
    void this.refresh.refresh();
  }

  close() {
    this.refresh.close();
    this.cards.dispose();
  }

  invalidate() {
    this.refresh.invalidate();
  }

  accept(task: CreationTaskView) {
    this.focusedTask = task.id;
    this.history.hidden = false;
    this.merge(task);
  }

  scrollTo(taskId: string) {
    this.history.querySelector(`[data-creation-task="${CSS.escape(taskId)}"]`)?.scrollIntoView({ block: "start" });
  }

  private async load(signal: AbortSignal) {
    if (!this.port.current()) return null;
    if (!this.port.direct) return (await this.port.api.list(this.port.project, signal)).tasks;
    return this.focusedTask ? [(await this.port.api.progress(this.focusedTask, signal)).task] : null;
  }

  private show(tasks: CreationTaskView[]) {
    if (!this.port.current()) return;
    this.tasks = tasks;
    this.paint();
    if (this.revealHistory) {
      this.revealHistory = false;
      this.history.scrollIntoView({ block: "start" });
    }
  }

  private merge(task?: CreationTaskView) {
    if (!this.port.current()) return;
    if (!task) return this.invalidate();
    this.tasks = [task, ...this.tasks.filter((value) => value.id !== task.id)].sort(
      (left, right) => right.createdAt - left.createdAt,
    );
    this.paint();
    this.refresh.afterMutation();
  }

  private paint() {
    this.cards.render(this.port.direct ? this.tasks.filter((task) => task.id === this.focusedTask) : this.tasks);
  }
}
