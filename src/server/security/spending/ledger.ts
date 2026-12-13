import { schedule } from "./maintenance.js";
import { randomUUID } from "node:crypto";
import type { RecordStore, RecordTransaction } from "../../storage-records/contracts.js";
import type { SpendEntry, SpendTarget, SpendOverview, SpendAlert, SpendRule } from "../../../shared/spending.js";
import { amount, keyOf, matches, parseSpendCommand, windowOf } from "./rules.js";
import {
  type Bounds,
  type Reservation,
  bucket,
  empty,
  parse,
  plus,
  release,
  reserveUnits,
  summarize,
  write,
} from "./buckets.js";
import { ControlFailure } from "../control/validation.js";
const config = "spending:rules";
const key = (id: string) => "spend:" + id;
function visible({ holds: _, ...e }: Reservation): SpendEntry {
  return e;
}
function decode(data: string) {
  return visible(JSON.parse(data) as Reservation);
}
async function reserve(tx: RecordTransaction, e: Reservation, rules: SpendRule[], bounds: Bounds) {
  const apply: Array<Awaited<ReturnType<typeof bucket>>> = [];
  for (const rule of rules.filter((r) => matches(r, e))) {
    const units = reserveUnits(rule, bounds);
    const b = await bucket(tx, rule, e.at);
    const current = plus(b.totals.used, b.totals.held);
    if (
      rule.enforce &&
      (units === undefined ||
        b.totals.unknown ||
        b.totals.overrun ||
        current >= rule.limit ||
        units > rule.limit - current)
    )
      return false;
    b.totals.held = plus(b.totals.held, units ?? 0);
    e.holds.push({ rule, units: units ?? 0 });
    apply.push(b);
  }
  for (const b of apply) await b.save(e.at);
  return true;
}
export class SpendingLedger {
  constructor(
    private readonly store: RecordStore,
    private readonly now: () => number = Date.now,
  ) {}
  start(send?: Parameters<typeof schedule>[1]) {
    return schedule(this.store, send);
  }
  async begin(target: SpendTarget, accounts: string[], channel: SpendEntry["channel"], bounds: Bounds = {}) {
    if (
      (bounds.tokens !== undefined && !amount(bounds.tokens)) ||
      (bounds.cost !== undefined && (!amount(bounds.cost) || !bounds.currency || !/^[A-Z]{3}$/.test(bounds.currency)))
    )
      throw new ControlFailure("invalid", 400);
    const id = randomUUID();
    const allowed = await this.store.transaction(async (tx) => {
      const { owner, runtimeId, model, projectId, botId, source, workload } = target;
      const e: Reservation = {
        owner,
        runtimeId,
        model,
        projectId,
        botId,
        source,
        workload,
        id,
        accounts,
        channel,
        status: "pending",
        at: this.now(),
        holds: [],
      };
      const rules = parse<SpendRule[]>(await tx.get(config), []);
      const ok = await reserve(tx, e, rules, bounds);
      if (!ok) {
        e.status = "blocked";
        e.holds = [];
        await summarize(tx, e);
      }
      await write(tx, key(id), ok ? "spend-active" : "spend-history", e, e.at, null);
      return ok;
    });
    if (!allowed) throw new ControlFailure("budget", 403);
    return id;
  }
  async finish(id: string, status: "done" | "failed" | "uncertain" | "unsent", actual: Bounds = {}) {
    return this.store.transaction((tx) => this.complete(tx, id, status, actual));
  }
  private async complete(
    tx: RecordTransaction,
    id: string,
    status: "done" | "failed" | "uncertain" | "unsent",
    actual: Bounds,
    manual = false,
  ) {
    const row = await tx.get(key(id));
    if (!row || row.kind !== "spend-active") {
      if (manual) throw new ControlFailure("conflict", 409);
      return false;
    }
    const e = JSON.parse(row.data) as Reservation,
      now = this.now();
    if (manual && e.status !== "uncertain" && now - e.at < 86400000) throw new ControlFailure("conflict", 409);
    if (status === "unsent") {
      if (e.status !== "pending") return false;
      await release(tx, e, now, true);
      await tx.remove(row.id, row.revision);
      return true;
    }
    e.duration = Math.max(0, now - e.at);
    if (amount(actual.tokens)) e.tokens = actual.tokens;
    if (amount(actual.cost) && actual.currency) {
      e.cost = actual.cost;
      e.currency = actual.currency;
    }
    // A provider completion alone cannot clear a hard monetary or token reservation.
    const missing = e.holds.some(({ rule }) => rule.enforce && reserveUnits(rule, e) === undefined);
    if (missing && manual) throw new ControlFailure("invalid", 400);
    e.status = missing ? "uncertain" : status;
    if (e.status !== "uncertain") {
      await release(tx, e, now);
      await summarize(tx, e);
      e.holds = [];
    }
    await write(tx, key(id), e.status === "uncertain" ? "spend-active" : "spend-history", e, now, row);
    return true;
  }
  async change(input: unknown, revision: number, actor: string, locale: string) {
    const command = parseSpendCommand(input);
    await this.store.transaction(async (tx) => {
      const row = await tx.get(config);
      if ((row?.revision ?? 0) !== revision) throw new ControlFailure("conflict", 409);
      const rules = parse<SpendRule[]>(row, []);
      if (command.action === "budget") {
        const r = { ...command.rule, locale };
        const index = rules.findIndex((v) => keyOf(v) === keyOf(r));
        if (index < 0 && rules.length >= 64) throw new ControlFailure("invalid", 400);
        rules[index < 0 ? rules.length : index] = r;
      } else if (command.action === "removeBudget") {
        if (!rules.splice(command.index, 1).length) throw new ControlFailure("conflict", 409);
      } else await this.complete(tx, command.id, command.outcome, command, true);
      const now = this.now();
      await write(tx, config, "spend-config", rules, now, row);
      await write(tx, "spend-audit:" + randomUUID(), "spend-audit", { actor, command, locale }, now, null);
    });
  }
  async overview(): Promise<SpendOverview> {
    return this.store.transaction(async (tx) => {
      const now = this.now(),
        row = await tx.get(config);
      const rules: SpendOverview["rules"] = [];
      for (const rule of parse<SpendRule[]>(row, [])) {
        const { used, held, unknown, overrun } = (await bucket(tx, rule, now)).totals;
        rules.push({ ...rule, used, held, unknown, ...(overrun ? { overrun: true } : {}) });
      }
      const days: SpendOverview["days"] = [];
      for (let i = 6; i >= 0; i--) {
        const date = windowOf("day", now - i * 86400000);
        days.push({ ...parse(await tx.get("spend-day:" + date), empty), date });
      }
      const recent = (await tx.list("spend-history", "application", { limit: 100 })).map((r) => decode(r.data));
      const unresolved = (await tx.list("spend-active", "application", { limit: 50, oldestFirst: true })).map((r) =>
        decode(r.data),
      );
      const alerts: SpendAlert[] = [];
      for (const kind of ["spend-alert", "spend-outbox"])
        for (const r of await tx.list(kind, "application", { limit: 12 }))
          alerts.push(JSON.parse(r.data) as SpendAlert);
      return {
        revision: row?.revision ?? 0,
        rules,
        days,
        recent,
        unresolved,
        alerts: alerts.sort((a, b) => b.at - a.at).slice(0, 12),
      };
    });
  }
}
