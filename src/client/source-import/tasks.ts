import type { SourceStageView } from "../../shared/packages/stages/contracts.js";
import { createSerialPoller } from "../core/serial-poller.js";
import { SourceApiError, type sourceImportApi } from "./api.js";

export const sourceInProgress = (task: SourceStageView) =>
  ["uploading", "uploaded", "acquiring", "writing", "removing"].includes(task.state) ||
  (task.state === "reserved" && task.request.source.kind === "github");

const READ_TIMEOUT = 15_000;
const AUTO_REFRESH_DURATION = 180_000;
const MAX_READ_FAILURES = 3;

interface SourceTaskView {
  render(task: SourceStageView, pending: boolean): void;
  empty(empty: boolean): void;
  status(status: { kind: "paused" } | { kind: "failed"; error: unknown; paused: boolean } | null): void;
}

/** A dialog owns one timer and at most one read. Mutations may deliver newer revisions while a read is in flight. */
export class SourceTaskList {
  private tasks = new Map<string, SourceStageView>();
  private pending = new Set<string>();
  private polling = false;
  private deadline = 0;
  private failures = 0;
  private requested = 0;
  private readonly poller;

  constructor(
    private readonly api: Pick<ReturnType<typeof sourceImportApi>, "list">,
    private readonly signal: AbortSignal,
    private readonly view: SourceTaskView,
  ) {
    this.poller = createSerialPoller({
      read: (current) => this.read(current),
      enabled: () => this.polling && !signal.aborted,
      interval: 1500,
      hiddenInterval: 5000,
    });
    signal.addEventListener("abort", () => this.poller.reset(), { once: true });
  }

  get(id: string) {
    return this.tasks.get(id);
  }

  merge(values: readonly SourceStageView[]) {
    if (this.signal.aborted) return;
    for (const task of [...values].reverse()) {
      const prior = this.tasks.get(task.id);
      if (prior && prior.revision >= task.revision) continue;
      this.tasks.set(task.id, task);
      this.view.render(task, this.pending.has(task.id));
    }
    this.view.empty(![...this.tasks.values()].some((task) => task.state !== "removed"));
  }

  async command(id: string, operation: () => Promise<void>) {
    const task = this.tasks.get(id);
    if (!task || this.pending.has(id) || this.signal.aborted) return;
    this.pending.add(id);
    this.view.render(task, true);
    try {
      await operation();
    } finally {
      this.pending.delete(id);
      const current = this.tasks.get(id);
      if (current && !this.signal.aborted) this.view.render(current, false);
    }
  }

  refresh() {
    if (this.signal.aborted) return;
    this.polling = true;
    this.deadline = performance.now() + AUTO_REFRESH_DURATION;
    this.failures = 0;
    this.requested++;
    if (!this.poller.pending) return this.poller.run();
  }

  private async read(current: () => boolean) {
    const requested = this.requested;
    const remaining = Math.ceil(this.deadline - performance.now());
    if (remaining <= 0) {
      this.view.status({ kind: "paused" });
      this.polling = false;
      return;
    }
    try {
      const request = AbortSignal.any([this.signal, AbortSignal.timeout(Math.min(remaining, READ_TIMEOUT))]);
      const values = await this.api.list(request);
      if (!current()) return;
      this.merge(values);
      // A mutation may have requested an authoritative read while this older list was still in flight.
      if (requested !== this.requested) return 0;
      this.failures = 0;
      this.view.status(null);
      this.polling = [...this.tasks.values()].some(sourceInProgress);
    } catch (error) {
      if (!current()) return;
      if (requested !== this.requested) return 0;
      const denied = error instanceof SourceApiError && (error.status === 401 || error.status === 403);
      this.polling = !denied && ++this.failures < MAX_READ_FAILURES;
      this.view.status({ kind: "failed", error, paused: !this.polling });
      if (this.polling) return 3000 * this.failures;
    }
  }
}
