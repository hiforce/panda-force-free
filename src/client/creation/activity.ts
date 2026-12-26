import { CreationActivityView, creationActive } from "./activity-view.js";
import { onVisible } from "../core/view-life.js";
import type { CreationTaskView } from "../../shared/creation/contracts.js";
import type { Translate } from "../../shared/i18n/messages.js";

import { errorText, getBrowserI18n, localizeText } from "../i18n/index.js";

import { creationApiFor, CreationApiError } from "./api.js";
import { storage, STORAGE_KEYS } from "../core/storage.js";
import { aggregateCreationActivity, type ActivityTask } from "./activity-model.js";
import { CreationHistoryControl } from "./history-control.js";
import { readCreationActivityCache, readableActivity, creationAccessChanged } from "./session-snapshots.js";

export { creationStateLabels } from "./state.js";
export { creationActive };
/** Both entry pages share owner-scoped records; the modal and native thread are never the navigation identity. */
export class CreationActivity {
  private readonly history: CreationHistoryControl;
  private historyRevision = 0;
  private historyBefore = 0;
  private visible = false;
  private timer?: ReturnType<typeof setTimeout>;

  private tasks: ActivityTask[] = [];
  private readonly view: CreationActivityView;
  private readonly cacheKey: string;
  private readonly unsubscribe: () => void;
  private readonly changed = () => {
    if (this.visible) void this.refresh();
  };
  private readonly accessChanged = (event: Event) => {
    const { identity, allowed } = (event as CustomEvent<{ identity: string; allowed: boolean }>).detail;
    if (identity !== this.identity) return;
    this.tasks = readableActivity(this.identity, this.tasks);
    if (this.visible) {
      this.view.render();
      if (allowed) this.changed();
    }
  };
  private readonly stopVisibility: () => void;
  private read?: AbortController;
  private disposed = false;
  constructor(
    private readonly host: HTMLElement,
    private readonly t: Translate,
    private readonly identity: string,
    projects: () => { id: string; name: string }[],
    navigate: (path: string) => void,
    options: { limit?: number; presentation?: "list" | "sidebar" } = {},
  ) {
    host.classList.add("creation-activity");
    this.cacheKey = STORAGE_KEYS.creationSnapshotFor(identity, "list");
    const cached = readCreationActivityCache(identity);
    if (cached && Date.now() - cached.at < 300000) this.tasks = aggregateCreationActivity(cached.tasks);
    this.historyBefore = cached?.before ?? 0;
    this.history = new CreationHistoryControl(
      identity,
      () => {
        this.historyRevision++;
        this.view.invalidate();
        this.view.render();
        this.view.paintHistory();
        if (this.visible && !this.history.waiting) void this.refresh();
      },
      (scope, taskId) => {
        this.tasks = this.tasks.filter(
          (row) => row.scope !== scope || (taskId !== undefined && row.task.id !== taskId),
        );
        storage.removeSession(this.cacheKey);
      },
      () => this.historyBefore || Math.max(0, ...this.tasks.map(({ task }) => task.createdAt + 1)),
    );
    this.view = new CreationActivityView(host, t, this.history, projects, navigate, options, {
      readTasks: () => this.tasks,
      refresh: () => this.refresh(),
    });
    this.unsubscribe = getBrowserI18n().subscribe(() => {
      if (this.visible) {
        this.view.show();
      }
    });
    window.addEventListener(creationAccessChanged, this.accessChanged);
    window.addEventListener("panda-force:creation-changed", this.changed);
    this.stopVisibility = onVisible(this.changed, 3000, undefined, () => clearTimeout(this.timer));
  }
  show() {
    if (this.disposed) return;
    this.view.show();
    if (this.visible) return;
    this.visible = true;
    void this.refresh();
  }
  hide() {
    this.visible = false;
    this.read?.abort();
    this.read = undefined;
    clearTimeout(this.timer);
  }
  accept(scope: ActivityTask["scope"], value: CreationTaskView) {
    const {
      id,
      projectId,
      state,
      generation,
      prompt,
      goal,
      model,
      effort,
      cancelRequested,
      artifact,
      failure,
      question,
      createdAt,
      updatedAt,
      previousTaskId,
      creation,
      document,
      documentStatus,
    } = value;
    const task: CreationTaskView = {
      id,
      projectId,
      state,
      generation,
      prompt,
      goal,
      model,
      effort,
      cancelRequested,
      artifact,
      failure,
      question,
      createdAt,
      updatedAt,
      previousTaskId,
      creation,
      document,
      documentStatus,
    };
    let changed = false;
    this.tasks = this.tasks.map((row) => {
      if (row.scope !== scope || row.task.id !== task.id || row.task.updatedAt > task.updatedAt) return row;
      changed = true;
      return { scope, task };
    });
    if (changed && this.visible) this.view.render();
  }
  dispose() {
    if (this.disposed) return;
    this.hide();
    this.disposed = true;
    this.unsubscribe();
    this.history.dispose();
    window.removeEventListener(creationAccessChanged, this.accessChanged);
    window.removeEventListener("panda-force:creation-changed", this.changed);
    this.stopVisibility();

    this.host.classList.remove("creation-activity");
  }
  private async refresh() {
    if (!this.visible || this.read || document.hidden) return;
    const controller = (this.read = new AbortController());

    const historyRevision = this.historyRevision;
    clearTimeout(this.timer);
    const status = this.host.querySelector<HTMLElement>("[data-activity-status]")!,
      button = this.host.querySelector<HTMLButtonElement>("[data-activity-refresh]")!;
    button.disabled = true;
    if (this.tasks.length) status.hidden = true;
    try {
      const response = await loadActivity(controller.signal, () => this.tasks);
      if (!response || controller.signal.aborted || !this.visible || historyRevision !== this.historyRevision) return;
      const { failed, revoked, tasks, before } = response;
      this.tasks = readableActivity(this.identity, tasks);
      this.historyBefore = before ?? this.historyBefore;
      localizeText(status, "creation.activityLoadFailed", {}, this.t);
      status.hidden = !failed;
      status.dataset.error = String(failed);
      this.view.render();
      if (!failed && (this.tasks.length || !tasks.length))
        storage.setSessionJson(this.cacheKey, { at: Date.now(), tasks: this.tasks, before: this.historyBefore });
      else if (revoked) storage.removeSession(this.cacheKey);
    } catch (error) {
      status.textContent = errorText(
        error instanceof CreationApiError ? error.payload : null,
        this.t,
        "creation.activityLoadFailed",
      );
      status.dataset.error = "true";
      status.hidden = false;
    } finally {
      if (this.read === controller) {
        this.read = undefined;
        this.view.paintHistory();
        button.disabled = false;
        if (this.visible)
          this.timer = setTimeout(
            () => void this.refresh(),
            historyRevision !== this.historyRevision
              ? 0
              : this.tasks.some(({ task }) => creationActive(task))
                ? 2000
                : 10000,
          );
      }
    }
  }
}

async function loadActivity(signal: AbortSignal, readCurrent: () => ActivityTask[]) {
  const results = await Promise.allSettled(
    (["application", "personal"] as const).map(async (scope) => {
      const result = await creationApiFor(scope === "personal" ? "personal" : "").list("*", signal);
      return { tasks: result.tasks.map((task) => ({ task, scope })), before: result.before };
    }),
  );
  if (signal.aborted) return;
  const tasks = readCurrent();
  const boundaries = results.flatMap((result) =>
    result.status === "fulfilled" && Number.isSafeInteger(result.value.before) ? [result.value.before] : [],
  );

  const current = new Map(tasks.map((row) => [JSON.stringify([row.scope, row.task.id]), row]));
  const records = results
    .flatMap((result, index) =>
      result.status === "fulfilled"
        ? result.value.tasks
        : result.reason instanceof CreationApiError && [401, 403, 404].includes(result.reason.status)
          ? []
          : tasks.filter((row) => row.scope === (index ? "personal" : "application")),
    )
    .map((row) => {
      const known = current.get(JSON.stringify([row.scope, row.task.id]));
      return known && known.task.updatedAt > row.task.updatedAt
        ? { ...known, task: { ...known.task, creation: row.task.creation ?? known.task.creation } }
        : row;
    })
    .sort((a, b) => b.task.createdAt - a.task.createdAt);

  const failed = results.some((result) => result.status === "rejected");
  const revoked = results.some(
    (result) =>
      result.status === "rejected" &&
      result.reason instanceof CreationApiError &&
      [401, 403, 404].includes(result.reason.status),
  );
  return {
    revoked,
    failed,
    tasks: aggregateCreationActivity(records),
    before: boundaries.length ? Math.max(...boundaries) : undefined,
  };
}
