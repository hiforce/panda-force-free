import { randomUUID } from "node:crypto";
import type { CreationProgress } from "../../../shared/creation/contracts.js";
import type { ApplicationVisibleEvent } from "../../../shared/engine/application-tools.js";
import type { CreationLease } from "../contracts.js";
import type { CreationProgressStore } from "../ports.js";

/** Buffer one execution's visible snapshots and write them in order using its original lease. */
export class CreationRunProgress {
  private queued = Promise.resolve();
  private hasMessageSnapshots = false;
  private identities = new Map<string, { id: string; at: number }>();
  private snapshots = new Map<string, ApplicationVisibleEvent>();
  private snapshotTimer: ReturnType<typeof setTimeout> | undefined;

  constructor(
    private readonly lease: CreationLease,
    private readonly store: Pick<CreationProgressStore, "record"> | undefined,
    private readonly now: () => number,
    private readonly diagnostic: (error: unknown) => void,
  ) {}

  record(stage: CreationProgress["stage"], text?: string) {
    return this.write(() => ({
      at: this.now(),
      generation: this.lease.generation,
      stage,
      ...(text ? { text } : {}),
    }));
  }

  message(text: string, suppressed: () => boolean) {
    // Engines exposing message snapshots report completed messages through that channel.
    if (this.hasMessageSnapshots || suppressed()) return;
    this.queued = this.queued.then(() => this.record("message", text));
    return this.queued;
  }

  visible(event: ApplicationVisibleEvent, suppressed: () => boolean) {
    if (event.kind === "message" && suppressed()) return;
    if (event.kind === "message") this.hasMessageSnapshots = true;
    const key = event.kind === "usage" ? "usage" : event.kind + ":" + event.id;
    this.snapshots.set(key, structuredClone(event));
    if (event.kind === "message" && event.complete) return this.flush();
    if (!this.snapshotTimer) this.snapshotTimer = setTimeout(() => void this.flush(), 250);
  }

  flush() {
    clearTimeout(this.snapshotTimer);
    this.snapshotTimer = undefined;
    for (const [key, event] of this.snapshots) {
      let identity = this.identities.get(key);
      if (!identity) {
        identity = { id: randomUUID(), at: this.now() };
        this.identities.set(key, identity);
      }
      const value: CreationProgress = {
        ...identity,
        generation: this.lease.generation,
        stage: event.kind,
        ...(event.kind === "message"
          ? { text: event.text, streaming: !event.complete, phase: event.phase }
          : event.kind === "activity"
            ? { operation: event.operation, status: event.status }
            : { usage: event.usage }),
      };
      this.queued = this.queued.then(() => this.write(() => value));
    }
    this.snapshots.clear();
    return this.queued;
  }

  drain() {
    return this.queued;
  }

  private async write(value: () => CreationProgress) {
    try {
      await this.store?.record(this.lease, value());
    } catch (error) {
      this.diagnostic(error);
    }
  }
}
