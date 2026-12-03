import type { WorkflowRecord } from "../../shared/delivery/workflow.js";
import { AsyncViewState } from "../core/async-view-state.js";
import { socialApi } from "./api.js";

/** A mutation or newer read supersedes a pending history snapshot. */
export class SocialPublicationHistory {
  private readonly reads: AsyncViewState;
  records: readonly WorkflowRecord[] = [];
  selected = "";

  constructor(
    lifetime: AbortSignal,
    private readonly api: Pick<typeof socialApi, "list" | "detail"> = socialApi,
  ) {
    this.reads = new AsyncViewState(lifetime);
  }

  get current() {
    return this.records.find((record) => record.plan.id === this.selected);
  }

  get pending() {
    return this.records.some(({ phase }) => phase === "queued" || phase === "running" || phase === "waiting");
  }

  cancelRead() {
    this.reads.cancel();
  }

  select(id: string) {
    if (this.selected === id) return;
    this.cancelRead();
    this.selected = id;
  }

  remember(record: WorkflowRecord) {
    this.cancelRead();
    this.records = [record, ...this.records.filter((item) => item.plan.id !== record.plan.id)];
    this.selected = record.plan.id;
  }

  async refresh(space: string, sourceProject?: string) {
    const request = this.reads.start();
    const signal = AbortSignal.any([request.signal, AbortSignal.timeout(15_000)]);
    try {
      const { publications } = await this.api.list(space, sourceProject, signal);
      if (!request.isCurrent()) return false;
      const previous = this.current;
      const retained =
        previous && !publications.some((item) => item.plan.id === previous.plan.id)
          ? (await this.api.detail(previous.plan.kind, previous.plan.id, signal)).publication
          : undefined;
      if (!request.isCurrent()) return false;
      signal.throwIfAborted();
      this.records = retained ? [retained, ...publications] : publications;
      if (!this.selected) this.selected = this.records[0]?.plan.id ?? "";
      return true;
    } catch (error) {
      if (request.isCurrent()) throw error;
      return false;
    }
  }
}
