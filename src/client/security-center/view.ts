import { spendingHtml } from "./spending.js";
import type { Translate, MessageId } from "../../shared/i18n/messages.js";
import { escapeHtml as e } from "../../shared/html.js";
import { networkModes, stopScopes, type SecurityOverview, type StopTarget } from "../../shared/security-center.js";
type Label = MessageId extends infer K ? (K extends `settings.security${infer Name}` ? Name : never) : never;
export function labels(t: Translate) {
  return (name: Label) => e(t(`settings.security${name}`));
}
type Text = ReturnType<typeof labels>;
function option(id: string, name: string, selected = false) {
  return `<option value="${e(id)}" ${selected ? "selected" : ""}>${e(name)}</option>`;
}
function button(action: string, label: string, primary = false, disabled = false) {
  return `<button type="button" class="wb-button${primary ? " primary" : ""}" data-sec="${action}" ${disabled ? "disabled" : ""}>${label}</button>`;
}
export function targets(state: SecurityOverview, scope: StopTarget["scope"]) {
  if (scope === "user") return state.users;
  if (scope === "account") return [...new Set(state.assignments.map((a) => a.account))].map((id) => ({ id, name: id }));
  return state.assets.filter((a) => a.kind === scope);
}
export function choices(state: SecurityOverview, scope: StopTarget["scope"], t: Translate) {
  const rows = targets(state, scope).filter((r) => !state.paused.some((p) => p.scope === scope && p.id === r.id));
  return rows.length ? rows.map((r) => option(r.id, r.name)).join("") : option("", labels(t)("Empty"));
}
function stops(state: SecurityOverview, m: Text) {
  const global = state.paused.some((p) => p.scope === "global");
  return `<section class="sc-emergency" data-stopped="${global}"><div class="sc-line"><h2>${global ? m("Stopped") : m("Running")}</h2>${button(global ? "run" : "stop", global ? m("Run") : m("Stop"))}</div><p>${m("Hint")}</p></section>
 <section><h2>${m("Scope")}</h2><div class="sc-grid">
 <label class="wb-field">${m("Category")}<select data-security-field="scope">${stopScopes
   .slice(1)
   .map((s) => option(s, m(s)))
   .join("")}</select></label>
 <label class="wb-field">${m("Target")}<select data-security-field="target"></select></label>${button("pause", m("Pause"))}</div>
 ${state.paused.map((p, i) => (p.scope === "global" ? "" : `<div class="sc-row"><span>${m(p.scope)} · ${e(targets(state, p.scope).find((a) => a.id === p.id)?.name ?? p.id)}</span>${button("resume-" + i, m("Resume"))}</div>`)).join("")}</section>`;
}
function access(state: SecurityOverview, m: Text) {
  const { network, ranges, maintenance, invitedOnly } = state.access;
  return `<section><div class="sc-line"><h2>${m("Access")}</h2>${button("issue", state.recoveryReady ? m("Replace") : m("Issue"))}</div>
 <p>${m("TrialHint")}</p>${state.addressKnown ? "" : `<p class="sc-alert">${m("Proxy")}</p>`}
 ${
   state.trialUntil
     ? `<p class="sc-alert">${m("Until")} · ${e(new Date(state.trialUntil).toLocaleTimeString())} · ${m(network)} ${e(ranges.join(", "))} ${maintenance ? m("Maintenance") : ""} ${invitedOnly ? m("Invited") : ""}</p><div class="sc-line">${button("rollback", m("Rollback"))}${button("confirm", m("Confirm"), true)}</div>`
     : `
 <label class="wb-field">${m("Network")}<select data-security-field="network">${networkModes.map((n) => option(n, m(n), n === network)).join("")}</select></label>
 <label class="wb-field" data-ranges ${network === "allowlist" ? "" : "hidden"}>${m("Ranges")}<textarea data-security-field="ranges" rows="3" spellcheck="false">${e(ranges.join("\n"))}</textarea></label>
 <label><input type="checkbox" data-security-field="invitedOnly" ${invitedOnly ? "checked" : ""}> ${m("Invited")}</label>
 <label><input type="checkbox" data-security-field="maintenance" ${maintenance ? "checked" : ""}> ${m("Maintenance")}</label>
 <div class="sc-line">${button("preview", m("Preview"))}${button("trial", m("Trial"), true, !state.recoveryReady)}</div>`
 }
 </section>`;
}
function billing(state: SecurityOverview, m: Text) {
  const sources = state.assets.filter((a) => a.source);
  return `<section><h2>${m("account")}</h2><p>${m("LimitsHint")}</p>
 ${
   sources.length
     ? `<label class="wb-field">${m("Source")}<select data-security-field="source">${sources.map((a) => option(a.source!, m(a.kind) + " · " + a.name)).join("")}</select></label>
 <div class="sc-grid"><label class="wb-field">${m("Alias")}<input data-security-field="account" maxlength="64" autocomplete="off"></label>
 <label class="wb-field">${m("Limit")}<select data-security-field="limit">${(["unknown", "alerts", "provider"] as const).map((x) => option(x, m(x))).join("")}</select></label>${button("assign", m("Bind"))}</div>`
     : m("Empty")
 }
 ${state.assignments.map((a) => `<div class="sc-row"><span>${e(sources.find((r) => r.source === a.source)?.name ?? a.source)}</span><strong>${e(a.account)} · ${m(a.limit)}</strong></div>`).join("")}</section>`;
}
function capabilities(c: NonNullable<SecurityOverview["assets"][number]["controls"]>, m: Text) {
  const unverified = [
    !c.usageReporting && m("Usage"),
    !c.outputLimit && m("Output"),
    !c.costEstimation && m("Estimate"),
    !c.providerHardLimit && m("Hard"),
    !c.cancellation && m("CancelAbility"),
  ].filter(Boolean);
  return (
    " · " +
    m(c.requestInterception ? "Request" : "Task") +
    (c.cancellation ? " · " + m("Cancel") : "") +
    (unverified.length ? "</p><p>" + m("UnknownControls") + " · " + unverified.join(" / ") : "")
  );
}
function inventory(state: SecurityOverview, m: Text) {
  return `<section><h2>${m("Asset")} · ${state.assets.length}</h2><p>${m("InventoryHint")}</p>
 ${state.unavailable.length ? `<p class="sc-alert">${m("Unavailable")} · ${state.unavailable.map(m).join(" / ")}</p>` : ""}
 ${state.assets.map((a) => `<div class="sc-row"><div><strong data-i18n-ignore>${e(a.name)}</strong><p>${m(a.kind)}${a.count !== undefined ? " · " + m("Keys") + " " + a.count : ""}${a.controls ? capabilities(a.controls, m) : ""}</p></div>${a.high ? `<span class="sc-alert">${m("Risk")}</span>` : ""}</div>`).join("")}</section>`;
}
export function securityHtml(state: SecurityOverview, t: Translate) {
  const m = labels(t);
  return `<div class="sc-center"><header class="sc-line"><strong>${m("Overview")}</strong>${button("refresh", m("Refresh"))}</header>
 <p data-result role="status" tabindex="-1"></p>
 <div data-code hidden><p>${m("Code")}</p><code data-i18n-ignore></code>${button("dismiss", m("Dismiss"))}</div>
 ${spendingHtml(state, m)}${stops(state, m)}<section data-devices></section>${access(state, m)}<section data-git-access></section>${billing(state, m)}${inventory(state, m)}</div>`;
}
