import { escapeHtml as e } from "../../shared/html.js";
import type { SecurityOverview } from "../../shared/security-center.js";
import {
  spendPeriods,
  spendScopes,
  spendMetrics,
  type SpendCommand,
  type SpendRule,
  type SpendEntry,
} from "../../shared/spending.js";
import type { MessageId } from "../../shared/i18n/messages.js";
import { setMessageHtml } from "../i18n/index.js";
type Text = (
  name: MessageId extends infer K ? (K extends `settings.security${infer Name}` ? Name : never) : never,
) => string;
function option(value: string, label: string) {
  return `<option value="${e(value)}">${e(label)}</option>`;
}
function input(name: string, title: string, html: string) {
  return `<label class="wb-field">${title}<select data-budget="${name}">${html}</select></label>`;
}
function num(n: number) {
  return n.toLocaleString();
}
function edit(m: Text) {
  return `<details><summary>${m("SpendNew")}</summary><div class="sc-budget-form">
 ${input("scope", m("Category"), spendScopes.map((v) => option(v, m(v))).join(""))}
 ${input("id", m("Target"), "")}
 ${input("metric", m("SpendMetric"), spendMetrics.map((v) => option(v, m(v))).join(""))}
 ${input("period", m("SpendPeriod"), spendPeriods.map((v) => option(v, m(v))).join(""))}
 <label class="wb-field">${m("SpendCap")}<input type="number" step="1" min="1" inputmode="numeric" data-budget="limit"></label>
 <label class="wb-field" hidden>${m("SpendCurrency")}<input data-budget="currency" maxlength="3" value="USD"></label>
 ${input("mode", m("SpendMode"), option("observe", m("SpendObserve")) + option("enforce", m("SpendEnforce")))}
 </div><label><input type="checkbox" data-budget="email"> ${m("SpendMail")}</label>
 <p>${m("SpendWarn")}</p><button class="wb-button primary" type="button" data-sec="budget">${m("SpendSave")}</button></details>`;
}
function ledgerRow(row: SpendEntry, m: Text, active = false) {
  const time = new Date(row.at).toISOString().slice(5, 19).replace("T", " ");
  const name = [row.runtimeId ?? row.source, row.model, row.botId, row.projectId].filter(Boolean).join(" · ");
  const review = active && (row.status === "uncertain" || Date.now() - row.at >= 86400000);
  return `<div class="sc-row"><div><strong data-i18n-ignore>${e(name) || m(row.channel)}</strong><p>${time} · ${m(row.channel)} · ${m(row.status)} · ${e(row.owner)}</p>
 ${active ? `<code>${e(row.id)}</code>` : ""}
 ${
   review
     ? `<details data-receipt="${e(row.id)}"><summary>${m("Confirm")}</summary><p>${m("SpendReview")}</p>
 <div class="sc-budget-form">${["tokens", "cost", "SpendCurrency"].map((key) => `<label class="wb-field">${m(key as "tokens" | "cost" | "SpendCurrency")}<input data-amount="${key}" ${key === "SpendCurrency" ? 'maxlength="3"' : 'type="number" min="0"'}></label>`).join("")}</div>
 ${(["done", "failed"] as const).map((s) => `<button type="button" class="wb-button" data-sec="reconcile:${row.id}:${s}">${m(s)}</button>`).join("")}</details>`
     : ""
 }</div><span>${row.tokens === undefined ? "—" : num(row.tokens) + " Token"}</span></div>`;
}
export function spendingHtml(state: SecurityOverview, m: Text) {
  const data = state.spending;
  if (!data) return "";
  const today = data.days.at(-1)!;
  const max = Math.max(1, ...data.days.map((d) => d.calls));
  const counts = new Map<string, number>();
  for (const e of data.recent)
    if (e.runtimeId && e.channel !== "gateway" && e.status !== "blocked")
      counts.set(e.runtimeId, (counts.get(e.runtimeId) ?? 0) + 1);
  return `<section class="sc-budget"><div class="sc-line"><h2>${m("SpendTitle")}</h2><span>${m("SpendToday")}</span></div>
 <div class="sc-kpis">${(
   [
     ["calls", today.calls],
     ["tokens", today.tokens],
     ["SpendUnknown", today.unknown],
     ["blocked", today.blocked],
   ] as const
 )
   .map(([k, v]) => `<div><small>${m(k)}</small><strong>${num(v)}</strong></div>`)
   .join("")}</div>
 <p>${m("SpendHint")}</p><details><summary>${m("SpendWeek")}</summary>
 ${data.days.map((d) => `<div class="sc-plot"><span>${e(d.date.slice(5))}</span><progress aria-label="${e(d.date)}" max="${max}" value="${d.calls}"></progress><span>${num(d.calls)}</span></div>`).join("")}
 <h2>${m("SpendTrend")}</h2>${
   [...counts]
     .sort((a, b) => b[1] - a[1])
     .slice(0, 5)
     .map(([name, n]) => `<div class="sc-row"><span data-i18n-ignore>${e(name)}</span><strong>${n}</strong></div>`)
     .join("") || m("Empty")
 }</details>
 <h2>${m("SpendRules")}</h2>
 ${data.rules.map((r, i) => `<div class="sc-row"><div><strong>${m(r.scope)} ${r.scope === "global" ? "" : e(r.id)} · ${m(r.metric)} ${e(r.currency ?? "")}</strong><p>${r.metric === "parallel" ? "" : m(r.period) + " · "}${m(r.enforce ? "SpendEnforce" : "SpendObserve")} · ${num(r.used)} / ${num(r.limit)} · ${m("SpendHeld")} ${num(r.held)} · ${m("SpendUnknown")} ${r.unknown}</p>${r.overrun && r.enforce ? "<p>" + m("SpendOverrunBlocked") + "</p>" : ""}<progress aria-label="${m(r.metric)}" value="${Math.min(r.limit, r.used + r.held)}" max="${r.limit}"></progress></div><button type="button" class="wb-button" data-sec="removeBudget:${i}">${m("SpendRemove")}</button></div>`).join("")}
 ${edit(m)}
 ${data.alerts.length ? `<details open><summary>${m("SpendAlerts")}</summary>${data.alerts.map((a) => `<p>${e(new Date(a.at).toISOString().slice(0, 16))} · ${m(a.scope)} · ${m(a.metric)} · ${a.overrun ? m("SpendOverrun") : a.threshold + "%"} · ${m(a.delivery)}</p>`).join("")}</details>` : ""}
 <details><summary>${m("SpendActive")} · ${data.unresolved.length}</summary>${data.unresolved.map((v) => ledgerRow(v, m, true)).join("")}</details>
 <details><summary>${m("SpendList")} · ${data.recent.length}</summary>${data.recent.map((v) => ledgerRow(v, m)).join("")}</details></section>`;
}
function field(host: HTMLElement, key: string) {
  return host.querySelector<HTMLInputElement>(`[data-budget="${key}"]`)!;
}
export function bindSpending(host: HTMLElement, state: SecurityOverview, m: Text) {
  const d = state.spending;
  if (!d) return;
  const scope = field(host, "scope"),
    metric = field(host, "metric"),
    period = field(host, "period");
  period.value = "day";
  const update = () => {
    const targets = new Map<string, string>();
    const add = (id?: string, label?: string) => {
      if (id) targets.set(id, label ?? id);
    };
    if (scope.value === "global") add("all", m("global"));
    if (scope.value === "user") state.users.forEach((u) => add(u.id, u.name));
    if (scope.value === "account") state.assignments.forEach((a) => add(a.account));
    for (const asset of state.assets) {
      if (asset.kind === scope.value) add(asset.id, asset.name);
      if (scope.value === "source") add(asset.source, asset.name);
    }
    for (const v of [...d.recent, ...d.unresolved]) {
      if (scope.value === "model") add(v.model);
      if (scope.value === "project") add(v.projectId);
      if (scope.value === "source" && v.source && !targets.has(v.source)) add(v.source);
    }
    setMessageHtml(
      field(host, "id"),
      [...targets].map(([id, name]) => option(id, name)).join("") || option("", m("Empty")),
    );
  };
  scope.onchange = update;
  update();
  metric.onchange = () => {
    field(host, "currency").closest("label")!.hidden = metric.value !== "cost";
    period.disabled = metric.value === "parallel";
  };
}
export function spendCommand(host: HTMLElement, action: string): SpendCommand | undefined {
  const [name, id, status] = action.split(":");
  if (name === "removeBudget") return { action: name, index: Number(id) };
  if (name === "reconcile") {
    const row = host.querySelector<HTMLElement>(`[data-receipt="${id}"]`)!;
    const get = (k: string) => row.querySelector<HTMLInputElement>(`[data-amount="${k}"]`)!.value;
    return {
      action: name,
      id: id!,
      outcome: status === "done" ? "done" : "failed",
      ...(get("tokens") ? { tokens: Number(get("tokens")) } : {}),
      ...(get("cost") ? { cost: Number(get("cost")), currency: get("SpendCurrency").toUpperCase() } : {}),
    };
  }
  if (name !== "budget") return;
  const value = (k: string) => field(host, k).value;
  return {
    action: "budget",
    rule: {
      scope: value("scope") as SpendRule["scope"],
      id: value("id"),
      period: value("period") as SpendRule["period"],
      metric: value("metric") as SpendRule["metric"],
      limit: Number(value("limit")),
      enforce: value("mode") === "enforce",
      email: field(host, "email").checked,
      ...(value("metric") === "cost" ? { currency: value("currency").toUpperCase() } : {}),
    },
  };
}
