import { isMetadataPending } from "../../shared/async-value.js";

export function maintainPublicationLease(heartbeatWork: () => unknown, finishPendingOnFailure = false) {
  let active = true;
  let pending: Promise<void> | null = null;
  const refresh = () => (active ? heartbeatWork() : undefined);
  const stop = () => {
    active = false;
    clearInterval(interval);
    return pending;
  };
  const failed = () => {
    clearInterval(interval);
    if (!finishPendingOnFailure) active = false;
  };
  const interval = setInterval(() => {
    try {
      const result = pending ? pending.then(refresh) : refresh();
      if (!isMetadataPending(result)) return;
      const settled = Promise.resolve(result)
        .then(() => undefined, failed)
        .finally(() => {
          if (pending === settled) pending = null;
        });
      pending = settled;
    } catch {
      failed();
    }
  }, 15000);
  interval.unref();
  return stop;
}

/** Owns worker polling, wakes and shutdown independently of the leased job. */
export abstract class PublicationWorkerLoop {
  private running: Promise<void> | null = null;
  private wakePending = false;
  private timer: ReturnType<typeof setInterval> | undefined;
  protected stopped = false;

  constructor(
    protected readonly report: (code: string) => void,
    autoPoll = false,
    private readonly keepPendingWake = true,
  ) {
    if (autoPoll) this.poll();
  }

  private poll() {
    this.timer = setInterval(() => this.wake(), 5000);
    this.timer.unref();
  }

  start() {
    if (this.timer || this.stopped) return;
    this.poll();
    this.wake();
  }

  wake() {
    if (this.stopped) return;
    if (this.running) {
      this.wakePending ||= this.keepPendingWake;
      return;
    }
    this.running = this.drain()
      .catch(() => this.report("workerUnavailable"))
      .finally(() => {
        this.running = null;
        if (this.wakePending) {
          this.wakePending = false;
          this.wake();
        }
      });
  }

  async idle() {
    if (!this.keepPendingWake) {
      await this.running;
      return;
    }
    while (this.running) await this.running;
  }

  async stop() {
    this.stopped = true;
    clearInterval(this.timer);
    await this.running;
  }

  protected abstract drain(): Promise<void>;
}
