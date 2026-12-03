import type { CreationTaskView } from "../../shared/creation/contracts.js";
import { AsyncViewState } from "../core/async-view-state.js";

const maxConsecutiveFailures = 3;

interface CreationTaskRefreshPorts {
  load(signal: AbortSignal): Promise<CreationTaskView[] | null>;
  show(tasks: CreationTaskView[]): void;
  report(error: unknown): void;
  delay(): number;
}

/** One refresh owns the scheduled work and the in-flight read for a mounted project panel. */
export class CreationTaskRefresh {
  private readonly view = new AsyncViewState();
  private reading = false;
  private closed = false;
  private refreshAfterRead = false;
  private revision = 0;
  private failures = 0;

  constructor(private readonly ports: CreationTaskRefreshPorts) {}

  refresh() {
    return this.read(false);
  }

  invalidate() {
    this.revision++;
  }

  afterMutation() {
    this.invalidate();
    if (this.reading) this.refreshAfterRead = true;
    else void this.refresh();
  }

  close() {
    this.closed = true;
    this.view.cancel();
  }

  private async read(automatic: boolean) {
    if (this.closed || this.reading) return;
    if (!automatic) this.failures = 0;
    const request = this.view.start();
    const revision = this.revision;
    this.reading = true;
    let repeat = true;
    try {
      const tasks = await this.ports.load(request.signal);
      if (!request.isCurrent()) return;
      if (tasks === null) repeat = false;
      else if (revision === this.revision) this.ports.show(tasks);
      this.failures = 0;
    } catch (error) {
      if (request.isCurrent() && revision === this.revision) {
        this.failures++;
        this.ports.report(error);
      }
    } finally {
      this.reading = false;
      if (request.isCurrent()) {
        if (this.refreshAfterRead) {
          this.refreshAfterRead = false;
          this.view.schedule(() => void this.refresh(), 0);
        } else if (repeat && this.failures < maxConsecutiveFailures)
          this.view.schedule(() => void this.read(true), this.ports.delay());
      }
    }
  }
}
