import type { Translate } from "../../shared/i18n/messages.js";
import { escapeHtml as e } from "../../shared/html.js";
import { setMessageHtml } from "../i18n/index.js";
import { requestJson } from "../core/http-json.js";
import { registerKey, sign, securityPath, type Options } from "./verification.js";

const notices = {
  device: "auth.noticeDevice",
  region: "auth.noticeRegion",
  failures: "auth.noticeFailures",
  changed: "auth.noticeChanged",
  recovery: "auth.noticeRecovery",
} as const;
interface Summary {
  passkey: boolean;
  totp: boolean;
  remaining: number;
  devices: { id: string; current: boolean; address: string; agent: string; seen: number }[];
  events: { at: number; reason: keyof typeof notices; address: string }[];
}
interface Setup {
  enrollment: string;
  codes: string[];
  secret?: string;
  challenge: string;
  handle: string;
}
function btn(action: string, text: string) {
  return `<button class="wb-button" type="button" data-login="${e(action)}">${e(text)}</button>`;
}
function deviceName(agent: string) {
  const os = /iPhone|iPad|Android|Windows|Macintosh|Linux/.exec(agent)?.[0];
  const browser = /Edg|Firefox|FxiOS|CriOS|Chrome|Safari/.exec(agent)?.[0];
  return [os, browser].filter(Boolean).join(" · ") || agent.slice(0, 40);
}
function summary(s: Summary, t: Translate) {
  const methods = [s.totp ? t("auth.authenticator") : "", s.passkey ? t("auth.passkey") : ""].filter(Boolean);
  return `<div class="sc-line"><h2>${e(t("auth.loginProtection"))}</h2><strong>${e(methods.join(" · ") || t("auth.twoOff"))}</strong></div>
 <p>${e(t("auth.loginHint"))}</p>
 <div class="sc-line login-methods">${btn("totp", t("auth.authenticator"))}${btn("passkey", t("auth.passkey"))}</div>
 ${methods.length ? `<div class="sc-line"><span>${e(t("auth.remainingCodes"))} · ${s.remaining}</span>${btn("disable", t("auth.disableFactors"))}</div>` : ""}
 <div class="sc-row"><h2>${e(t("auth.loginDevices"))}</h2>${btn("refresh", t("auth.checkAgain"))}</div>
 ${s.devices.map((d) => `<div class="sc-row"><div><strong data-i18n-ignore>${e(d.address || "—")}</strong><p>${e(t("auth.lastSeen"))} · ${e(new Date(d.seen).toLocaleString())}</p><small data-i18n-ignore>${e(deviceName(d.agent))}</small></div>${d.current ? `<strong>${e(t("auth.thisDevice"))}</strong>` : btn(d.id, t("auth.revokeDevice"))}</div>`).join("")}
 ${s.events.length ? `<h2>${e(t("auth.noticeTitle"))}</h2>` : ""}
 ${s.events
   .slice(0, 5)
   .map((x) => `<p>${e(t(notices[x.reason]))} · ${e(x.address || "—")} · ${e(new Date(x.at).toLocaleString())}</p>`)
   .join("")}`;
}
function setup(s: Setup, t: Translate) {
  return `<h2>${e(t(s.secret ? "auth.authenticator" : "auth.passkey"))}</h2>
 ${s.secret ? `<p>${e(t("auth.enterKey"))}</p><code data-i18n-ignore>${e(s.secret)}</code>` : ""}
 <p>${e(t("auth.codesHint"))}</p><div class="login-codes" data-i18n-ignore>${s.codes.map((code) => `<code>${e(code)}</code>`).join("")}</div>
 <label><input type="checkbox" required> ${e(t("auth.savedCodes"))}</label>
 ${s.secret ? `<label class="wb-field">${e(t("auth.sixDigits"))}<input type="text" inputmode="numeric" autocomplete="one-time-code" maxlength="6" required pattern="[0-9]{6}"></label>` : ""}
 <div class="sc-line">${btn("refresh", t("auth.abortCheck"))}${btn("finish", t("auth.startBinding"))}</div>`;
}
export function mountDevices(parent: HTMLElement, t: Translate, signal: AbortSignal) {
  const host = parent.querySelector<HTMLElement>("[data-devices]")!;
  let pending: Setup | undefined,
    busy = false;
  const post = <T>(body: object) => requestJson<T>(securityPath, { method: "POST", body, signal });
  async function finish(s: Setup) {
    for (const input of host.querySelectorAll("input")) if (!input.reportValidity()) return false;
    const data = s.secret
      ? { proof: host.querySelector<HTMLInputElement>('input[type="text"]')!.value }
      : await registerKey(s);
    const answer = await post<Options>({ action: "finish", enrollment: s.enrollment, ...data });
    if (answer.credential) await post({ action: "finish", enrollment: s.enrollment, ...(await sign(answer)) });
    return true;
  }
  async function run(action: string) {
    if (busy || signal.aborted || !host.isConnected) return;
    busy = true;
    host.setAttribute("aria-busy", "true");
    const notice = host.querySelector<HTMLElement>("[role=status]");
    if (notice) notice.textContent = t("auth.waitingProof");
    try {
      if (action === "totp" || action === "passkey") {
        pending = await post<Setup>({ action: "prepare", method: action });
        setMessageHtml(host, setup(pending, t) + '<p role="status"></p>');
        host.querySelector("input")?.focus();
        return;
      }
      if (action === "finish" && pending) {
        if (!(await finish(pending))) {
          if (notice) notice.textContent = "";
          return;
        }
      } else if (action !== "refresh") {
        if (!window.confirm(t("auth.confirmChange"))) {
          if (notice) notice.textContent = "";
          return;
        }
        await post(action === "disable" ? { action } : { action: "revoke", id: action });
      }
      pending = undefined;
      host.replaceChildren();
      const s = await requestJson<Summary>(securityPath, { cache: "no-store", signal });
      setMessageHtml(host, summary(s, t) + '<p role="status"></p>');
    } catch {
      if (signal.aborted) return;
      const target = host.querySelector<HTMLElement>("[role=status]");
      if (target) target.textContent = t("auth.verificationFailed");
      else
        setMessageHtml(
          host,
          `<p role="status">${e(t("auth.verificationFailed"))}</p>${btn("refresh", t("auth.checkAgain"))}`,
        );
    } finally {
      busy = false;
      host.removeAttribute("aria-busy");
    }
  }
  host.onclick = (event) => {
    const action =
      event.target instanceof Element ? event.target.closest<HTMLElement>("[data-login]")?.dataset.login : undefined;
    if (action) void run(action);
  };
  void run("refresh");
}
