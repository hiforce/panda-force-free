import {
  spendScopes,
  spendMetrics,
  spendPeriods,
  type SpendRule,
  type SpendEntry,
  type SpendCommand,
} from "../../../shared/spending.js";
import { isRecord } from "../../../shared/records.js";
import { ControlFailure } from "../control/validation.js";

function invalid(): never {
  throw new ControlFailure("invalid", 400);
}
export function amount(n: unknown): n is number {
  return typeof n === "number" && Number.isSafeInteger(n) && n >= 0;
}
export function parseSpendCommand(input: unknown): SpendCommand {
  if (!isRecord(input)) return invalid();
  const { action, rule: r, index, id, outcome, tokens, cost, currency } = input;
  if (action === "removeBudget" && amount(index)) return { action, index };
  if (
    action === "reconcile" &&
    typeof id === "string" &&
    /^[a-f0-9-]{36}$/.test(id) &&
    (outcome === "done" || outcome === "failed")
  ) {
    if (tokens !== undefined && !amount(tokens)) return invalid();
    if (cost !== undefined && (!amount(cost) || typeof currency !== "string" || !/^[A-Z]{3}$/.test(currency)))
      return invalid();
    return {
      action,
      id,
      outcome,
      ...(amount(tokens) ? { tokens } : {}),
      ...(amount(cost) && typeof currency === "string" ? { cost, currency } : {}),
    };
  }
  if (action !== "budget" || !isRecord(r)) return invalid();
  const scope = spendScopes.find((s) => s === r.scope),
    metric = spendMetrics.find((m) => m === r.metric),
    period = spendPeriods.find((p) => p === r.period);
  if (
    !scope ||
    !metric ||
    !period ||
    typeof r.id !== "string" ||
    !r.id.trim() ||
    r.id.length > 200 ||
    Array.from(r.id).some((c) => c.charCodeAt(0) < 32) ||
    !amount(r.limit) ||
    !r.limit ||
    typeof r.enforce !== "boolean" ||
    typeof r.email !== "boolean"
  )
    return invalid();
  if (metric === "cost" && (typeof r.currency !== "string" || !/^[A-Z]{3}$/.test(r.currency))) return invalid();
  return {
    action,
    rule: {
      scope,
      metric,
      period: metric === "parallel" ? "day" : period,
      id: scope === "global" ? "all" : r.id.trim(),
      limit: r.limit,
      enforce: r.enforce,
      email: r.email,
      ...(metric === "cost" ? { currency: String(r.currency) } : {}),
    },
  };
}
export function keyOf(r: SpendRule) {
  return JSON.stringify([r.scope, r.id, r.metric, r.period, r.currency]);
}
export function windowOf(period: SpendRule["period"], at: number) {
  return new Date(at).toISOString().slice(0, { minute: 16, hour: 13, day: 10, month: 7 }[period]);
}
export function matches(r: SpendRule, e: SpendEntry) {
  if ((r.metric === "gateway") !== (e.channel === "gateway")) return false;
  switch (r.scope) {
    case "global":
      return true;
    case "account":
      return e.accounts.includes(r.id);
    case "bot":
      return e.botId === r.id;
    case "runtime":
      return e.runtimeId === r.id;
    case "user":
      return e.owner === r.id;
    case "model":
      return e.model === r.id;
    case "source":
      return e.source === r.id;
    case "project":
      return e.projectId === r.id;
  }
}
