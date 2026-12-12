import { AsyncLocalStorage } from "node:async_hooks";
import type { SecuritySnapshot, StopTarget } from "../../../shared/security-center.js";
import { ControlFailure } from "./validation.js";

export interface ChargeTarget {
  owner: string;
  runtimeId?: string;
  source?: string;
  botId?: string;
}
interface Flight {
  target: ChargeTarget;
  controller: AbortController;
  revision: number;
}
export function applies(target: ChargeTarget, stop: StopTarget, state: SecuritySnapshot) {
  switch (stop.scope) {
    case "global":
      return true;
    case "user":
      return stop.id === target.owner;
    case "runtime":
      return stop.id === target.runtimeId;
    case "bot":
      return stop.id === target.botId;
    case "account":
      return state.assignments.some(
        (a) =>
          a.account === stop.id &&
          (a.source === target.source || (target.runtimeId && a.source === "runtime:" + target.runtimeId)),
      );
  }
}
type Current = SecuritySnapshot & { events?: readonly { action: string; target?: StopTarget }[] };
/** One poll per worker while requests are active. A failed policy read never permits new spending. */
export class Admission {
  private readonly active = new Set<Flight>();
  private readonly context = new AsyncLocalStorage<ChargeTarget>();
  private timer?: ReturnType<typeof setInterval>;
  private checking?: Promise<void>;
  constructor(private readonly policy: { snapshot(): Promise<Current> }) {}
  private scope(target: ChargeTarget) {
    const parent = this.context.getStore();
    return { ...parent, ...target, botId: target.botId ?? parent?.botId };
  }
  async assert(target: ChargeTarget) {
    const current = await this.policy.snapshot();
    if (current.paused.some((t) => applies(this.scope(target), t, current))) throw new ControlFailure("paused", 403);
    return current.revision;
  }
  refresh() {
    return (this.checking ??= this.check().finally(() => {
      this.checking = undefined;
    }));
  }
  private async check() {
    const snapshot = await this.policy.snapshot().catch(() => null);
    for (const flight of this.active) {
      if (!snapshot) {
        flight.controller.abort();
        continue;
      }
      const diff = snapshot.revision - flight.revision;
      if (diff <= 0) continue;
      const matches = (stop: StopTarget) => applies(flight.target, stop, snapshot);
      const recent = snapshot.events?.slice(0, diff);
      if (
        snapshot.paused.some(matches) ||
        diff > 100 ||
        recent?.some((e) => e.action === "recover" || (e.action === "pause" && e.target && matches(e.target)))
      )
        flight.controller.abort();
      flight.revision = snapshot.revision;
    }
  }
  async run<T>(
    input: ChargeTarget,
    signal: AbortSignal | undefined,
    work: (signal: AbortSignal) => Promise<T>,
  ): Promise<T> {
    const target = this.scope(input);
    signal?.throwIfAborted();
    const revision = await this.assert(target);
    const controller = new AbortController();
    const combined = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
    const flight = { target, controller, revision };
    this.active.add(flight);
    if (!this.timer) {
      this.timer = setInterval(() => void this.refresh(), 1000);
      this.timer.unref();
    }
    try {
      combined.throwIfAborted();
      return await this.context.run(target, () => work(combined));
    } finally {
      this.active.delete(flight);
      if (!this.active.size) {
        clearInterval(this.timer);
        this.timer = undefined;
      }
    }
  }
}
