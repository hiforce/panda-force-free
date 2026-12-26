import type { CreationTaskDetail } from "../../shared/creation/contracts.js";
import { creationActive } from "./activity.js";
import type { creationApiFor } from "./api.js";
import type { CreationSessionState } from "./session-state.js";

interface ReadPorts {
  api(): ReturnType<typeof creationApiFor>;
  present(task: CreationTaskDetail, rounds: CreationTaskDetail[]): void;
  cache(task: CreationTaskDetail, rounds: CreationTaskDetail[]): void;
  paintEarlier(): void;
  failed(error: unknown): void;
  hidden(): boolean;
}
/** Serial reads use the same epoch and goal revision as commands; stale finalizers never restart polling. */
export class CreationSessionReader {
  private flight?: { epoch: number; work: Promise<void>; ready: Promise<void> };
  private confirmedEpoch?: number;

  constructor(
    private readonly state: CreationSessionState,
    private readonly port: ReadPorts,
  ) {}
  private get running() {
    return Boolean(this.state.task && creationActive(this.state.task));
  }
  refresh(): Promise<void> {
    const { epoch, route } = this.state;
    if (this.flight?.epoch === epoch) return this.flight.work;
    if (!route?.id || this.state.historyLoading) return Promise.resolve();
    const ready = Promise.withResolvers<void>();
    const work = this.read(route.id, epoch, this.state.goalRevision, ready.resolve);
    this.flight = { epoch, work, ready: ready.promise };
    return work;
  }

  async taskForSubmission() {
    const { epoch } = this.state;
    if (this.confirmedEpoch !== epoch || !this.state.task) {
      const reading = this.refresh();
      await (this.flight?.epoch === epoch ? this.flight.ready : reading);
    }
    if (this.confirmedEpoch === epoch && this.state.epoch === epoch) return this.state.task;
  }

  private async read(id: string, epoch: number, goalRevision: number, ready: () => void) {
    const current = () => epoch === this.state.epoch && goalRevision === this.state.goalRevision;
    this.state.reading = true;
    clearTimeout(this.state.timer);
    try {
      const api = this.port.api();
      const signal = this.state.historyController.signal;
      const page =
        !this.state.conversation.page || Date.now() - this.state.historyCheckedAt >= 10000
          ? await api.rounds(id, undefined, signal)
          : null;
      if (!current()) return;
      if (page) this.state.historyCheckedAt = Date.now();
      const task =
        page?.details?.find((item) => item.id === page.latestTaskId) ??
        (await api.detail(page?.latestTaskId || this.state.task?.id || id, signal)).task;
      if (!current()) return;
      task.creation = page?.creation || this.state.task?.creation || this.state.conversation.page?.creation;
      if (this.state.task && this.state.task.state !== task.state) this.state.historyCheckedAt = 0;
      this.port.present(
        task,
        [...this.state.previous.values()]
          .map((value) => value.task)
          .filter((value) => value.id !== task.id)
          .concat(task)
          .sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id)),
      );
      this.confirmedEpoch = epoch;
      ready();
      const rounds = page
        ? await this.state.conversation.load(page, api.detail, this.state.previous, task, signal)
        : [...this.state.previous.values()]
            .map((value) => value.task)
            .filter((value) => value.id !== task.id)
            .concat(task)
            .sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id));
      if (!current()) return;
      this.port.present(task, rounds);
      this.port.cache(task, rounds);
      this.port.paintEarlier();
    } catch (error) {
      if (current()) this.port.failed(error);
    } finally {
      ready();
      if (this.flight?.epoch === epoch) this.flight = undefined;
      if (epoch === this.state.epoch) {
        this.state.reading = false;
        this.port.paintEarlier();
        if (!this.port.hidden() && (this.running || this.confirmedEpoch !== epoch))
          this.state.timer = setTimeout(
            () => {
              if (!this.port.hidden()) void this.refresh();
            },
            this.running ? 1500 : 10000,
          );
      }
    }
  }

  async loadEarlier() {
    const cursor = this.state.conversation.nextCursor,
      route = this.state.route,
      current = this.state.task,
      epoch = this.state.epoch;
    if (!cursor || !route?.id || !current || this.state.historyLoading || this.state.reading) return;
    this.state.historyLoading = true;
    this.state.historyFailed = false;
    this.port.paintEarlier();
    try {
      const signal = this.state.historyController.signal;
      const api = this.port.api();
      const page = await api.rounds(route.id, cursor, signal);
      if (epoch !== this.state.epoch) return;
      const selected = this.state.task;
      if (!selected) return;
      if (page.latestTaskId !== selected.id) this.state.historyCheckedAt = 0;
      const task = { ...selected, creation: page.creation };
      const rounds = await this.state.conversation.load(page, api.detail, this.state.previous, task, signal, true);
      if (epoch !== this.state.epoch || selected !== this.state.task) return;
      this.port.present(task, rounds);
      this.port.cache(task, rounds);
    } catch {
      if (epoch === this.state.epoch) this.state.historyFailed = true;
    } finally {
      if (epoch === this.state.epoch) {
        this.state.historyLoading = false;
        this.port.paintEarlier();
        void this.refresh();
      }
    }
  }
}
