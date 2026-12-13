import { createHash, randomUUID } from "node:crypto";
import type { RecordTransaction, StoredRecord } from "../../storage-records/contracts.js";
import type { SpendEntry, SpendRule, SpendAlert, SpendTotals } from "../../../shared/spending.js";
import { amount, keyOf, windowOf } from "./rules.js";
import { ControlFailure } from "../control/validation.js";
export interface Hold {
  rule: SpendRule;
  units: number;
}
export interface Reservation extends SpendEntry {
  holds: Hold[];
}
export interface Bucket {
  used: number;
  held: number;
  unknown: number;
  notified: number;
  overrun?: boolean;
}
export interface Bounds {
  tokens?: number;
  cost?: number;
  currency?: string;
}
export function plus(a: number, b: number) {
  const result = a + b;
  if (!amount(result)) throw new ControlFailure("conflict", 409);
  return result;
}
export function parse<T>(row: StoredRecord | null, fallback: T): T {
  return row ? (JSON.parse(row.data) as T) : fallback;
}
export async function write(
  tx: RecordTransaction,
  id: string,
  kind: string,
  data: object,
  at: number,
  row: StoredRecord | null,
) {
  await tx.put(
    { id, kind, owner: "application", revision: (row?.revision ?? 0) + 1, updatedAt: at, data: JSON.stringify(data) },
    row?.revision ?? null,
  );
}
export function reserveUnits(rule: SpendRule, bounds: Bounds) {
  switch (rule.metric) {
    case "cost":
      return rule.currency === bounds.currency ? bounds.cost : undefined;
    case "tokens":
      return bounds.tokens;
    case "failures":
      return 0;
    default:
      return 1;
  }
}
export async function bucket(tx: RecordTransaction, rule: SpendRule, at: number) {
  const period = rule.metric === "parallel" ? "active" : windowOf(rule.period, at);
  const id =
    "budget:" +
    createHash("sha256")
      .update(keyOf(rule) + period)
      .digest("hex");
  const row = await tx.get(id);
  const totals = parse<Bucket>(row, { used: 0, held: 0, unknown: 0, notified: 0 });
  return {
    totals,
    async save(now: number, exceeded = false) {
      const n = plus(totals.used, totals.held);
      const threshold = n >= rule.limit ? 100 : n / rule.limit >= 0.8 ? 80 : n / rule.limit >= 0.5 ? 50 : 0;
      const overrun = exceeded && !totals.overrun;
      if (overrun || threshold > totals.notified) {
        const alert: SpendAlert = {
          locale: rule.locale,
          at: now,
          scope: rule.scope,
          metric: rule.metric,
          threshold,
          ...(overrun ? { overrun: true } : {}),
          delivery: rule.email ? "pending" : "off",
        };
        await write(tx, "notice:" + randomUUID(), rule.email ? "spend-outbox" : "spend-alert", alert, now, null);
        totals.notified = Math.max(totals.notified, threshold);
        if (overrun) totals.overrun = true;
      }
      await write(tx, id, totals.held > 0 ? "budget-active" : "budget-window", totals, now, row);
    },
  };
}
export async function release(tx: RecordTransaction, entry: Reservation, now: number, unsent = false) {
  for (const { rule, units } of entry.holds) {
    const b = await bucket(tx, rule, entry.at);
    b.totals.held = plus(b.totals.held, -units);
    if (unsent) {
      await b.save(now);
      continue;
    }
    const actual =
      rule.metric === "parallel"
        ? 0
        : rule.metric === "failures"
          ? Number(entry.status === "failed")
          : reserveUnits(rule, entry);
    if (actual === undefined) b.totals.unknown++;
    else b.totals.used = plus(b.totals.used, actual);
    const exceeded =
      rule.enforce && (rule.metric === "tokens" || rule.metric === "cost") && actual !== undefined && actual > units;
    await b.save(now, exceeded);
  }
}
export const empty: SpendTotals = { calls: 0, gateway: 0, tokens: 0, unknown: 0, failures: 0, blocked: 0, duration: 0 };
export async function summarize(tx: RecordTransaction, e: SpendEntry) {
  const id = "spend-day:" + windowOf("day", e.at);
  const row = await tx.get(id),
    v = parse(row, { ...empty });
  if (e.status === "blocked") v.blocked++;
  else if (e.channel === "gateway") v.gateway++;
  else {
    v.calls++;
    if (e.status === "failed") v.failures++;
    if (e.tokens === undefined) v.unknown++;
    else v.tokens = plus(v.tokens, e.tokens);
    v.duration = plus(v.duration, e.duration ?? 0);
  }
  await write(tx, id, "spend-day", v, e.at, row);
}
