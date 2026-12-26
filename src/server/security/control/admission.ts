import { recover } from "../../../shared/operation-diagnostics.js";
import { AsyncLocalStorage } from "node:async_hooks";
import type { SecuritySnapshot, StopTarget } from "../../../shared/security-center.js";
import { ControlFailure } from "./validation.js";

import type { SpendTarget, SpendEntry } from "../../../shared/spending.js";
import type { SpendingLedger } from "../spending/ledger.js";
import type { Bounds } from "../spending/buckets.js";
export type ChargeTarget = SpendTarget;
interface Meter {
  detached?: boolean;
  channel?: SpendEntry["channel"];
  actual?: Bounds;
  bounds?: Bounds;
  failed?: boolean;
  uncertain?: boolean;
}
interface Flight {
  target: ChargeTarget;
  controller: AbortController;
  revision: number;
}
function deliveryOutcome(error: unknown, dispatched: boolean, aborted: boolean) {
  if (!dispatched || (error instanceof Error && "dispatched" in error && error.dispatched === false)) return "unsent";
  const code = error instanceof Error && "code" in error ? error.code : undefined;
  if (
    aborted ||
    (error instanceof Error && ["AbortError", "TimeoutError"].includes(error.name)) ||
    code === "deliveryUncertain" ||
    code === "timeout" ||
    code === "ETIMEDOUT" ||
    code === "ECONNRESET"
  )
    return "uncertain";
  return "failed";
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
  constructor(
    private readonly policy: { snapshot(): Promise<Current> },
    readonly ledger?: SpendingLedger,
  ) {}
  scope(target: ChargeTarget): ChargeTarget {
    const current = this.context.getStore();
    const parent = current?.owner === target.owner ? current : undefined;
    return {
      ...parent,
      ...target,
      projectId: target.projectId ?? parent?.projectId,
      botId: target.botId ?? parent?.botId,
    };
  }
  within<T>(input: ChargeTarget, work: () => Promise<T>) {
    return this.context.run(this.scope(input), work);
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
    const snapshot = await this.policy.snapshot().catch(recover("security/control/admission#89", null));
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
    meter: Meter = {},
  ): Promise<T> {
    // Gateway HTTP requests carry a snapshot taken at prompt entry, never ambient server state.
    const target = meter.detached ? input : this.scope(input);
    signal?.throwIfAborted();
    const state = await this.policy.snapshot();
    if (state.paused.some((t) => applies(target, t, state))) throw new ControlFailure("paused", 403);
    const revision = state.revision;
    const accounts = [
      ...new Set(
        state.assignments
          .filter((a) => a.source === target.source || a.source === "runtime:" + target.runtimeId)
          .map((a) => a.account),
      ),
    ];
    const ticket = await this.ledger?.begin(target, accounts, meter.channel ?? "task", meter.bounds);
    const controller = new AbortController();
    const combined = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
    const flight = { target, controller, revision };
    this.active.add(flight);
    if (!this.timer) {
      this.timer = setInterval(() => void this.refresh(), 1000);
      this.timer.unref();
    }
    let dispatched = false;
    try {
      combined.throwIfAborted();
      dispatched = true;
      const result = await this.context.run(target, () => work(combined));
      if (ticket)
        await this.ledger!.finish(
          ticket,
          meter.uncertain ? "uncertain" : meter.failed ? "failed" : "done",
          meter.actual,
        ).catch(() => console.warn("[spending] Settlement requires review", ticket));
      return result;
    } catch (error) {
      const outcome = deliveryOutcome(error, dispatched, combined.aborted);
      if (ticket)
        await this.ledger!.finish(
          ticket,
          outcome === "unsent" ? "unsent" : meter.uncertain ? "uncertain" : outcome,
          meter.actual,
        ).catch(() => console.warn("[spending] Failure requires review", ticket));
      throw error;
    } finally {
      this.active.delete(flight);
      if (!this.active.size) {
        clearInterval(this.timer);
        this.timer = undefined;
      }
    }
  }
}
