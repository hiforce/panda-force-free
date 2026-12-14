import { mountGitAccess } from "./git-access.js";
import { spendCommand, bindSpending } from "./spending.js";
import { mountDevices } from "../login-security/devices.js";
import type { Translate } from "../../shared/i18n/messages.js";
import type {
  SecurityOverview,
  StopScope,
  ControlCommand,
  NetworkMode,
  BillingAssignment,
} from "../../shared/security-center.js";
import { requestJson, hasJsonErrorStatus } from "../core/http-json.js";
import { setMessageHtml, setOpaqueText } from "../i18n/index.js";
import { choices, labels, securityHtml } from "./view.js";
const path = "/api/security-center";
function command(form: HTMLElement, state: SecurityOverview, action: string): ControlCommand | undefined {
  const field = (key: string) => form.querySelector<HTMLInputElement>(`[data-security-field="${key}"]`)!;
  if (action === "issue" || action === "rollback" || action === "confirm") return { action };
  if (action === "run" || action === "stop")
    return { action: action === "stop" ? "pause" : "resume", target: { scope: "global", id: "all" } };
  if (action.startsWith("resume-")) return { action: "resume", target: state.paused[Number(action.slice(7))]! };
  if (action === "pause")
    return { action, target: { scope: field("scope").value as StopScope, id: field("target").value } };
  if (action === "assign")
    return {
      action,
      source: field("source").value,
      account: field("account").value.trim(),
      limit: field("limit").value as BillingAssignment["limit"],
    };
  if (action === "preview" || action === "trial") {
    const network = field("network").value as NetworkMode;
    return {
      action,
      access: {
        network,
        ranges: network === "allowlist" ? field("ranges").value.trim().split(/\s+/) : [],
        invitedOnly: field("invitedOnly").checked,
        maintenance: field("maintenance").checked,
      },
    };
  }
}
function bind(host: HTMLElement, state: SecurityOverview, t: Translate) {
  const select = (name: string) => host.querySelector<HTMLSelectElement>(`[data-security-field="${name}"]`)!;
  const scope = select("scope");
  const fill = () => {
    setMessageHtml(select("target"), choices(state, scope.value as StopScope, t));
    host.querySelector<HTMLButtonElement>('[data-sec="pause"]')!.disabled = !select("target").value;
  };
  scope.onchange = fill;
  fill();
  const network = select("network");
  if (network)
    network.onchange = () => {
      host.querySelector<HTMLElement>("[data-ranges]")!.hidden = network.value !== "allowlist";
    };
  const source = select("source");
  if (source) {
    const change = () => {
      const a = state.assignments.find((row) => row.source === source.value);
      host.querySelector<HTMLInputElement>('[data-security-field="account"]')!.value = a?.account ?? "";
      select("limit").value = a?.limit ?? "unknown";
    };
    source.onchange = change;
    change();
  }
}
export function createSecuritySettings(t: Translate) {
  let current: AbortController | undefined;
  let root: HTMLElement | undefined;
  function hide() {
    current?.abort();
    current = undefined;
    root?.replaceChildren();
    root = undefined;
  }
  function show(host: HTMLElement) {
    hide();
    root = host;
    const { signal } = (current = new AbortController());
    const m = labels(t);
    let state: SecurityOverview | undefined,
      busy = false,
      timer: ReturnType<typeof setTimeout> | undefined;
    signal.addEventListener("abort", () => clearTimeout(timer), { once: true });
    function report(message: string) {
      const notice = host.querySelector<HTMLElement>("[data-result]")!;
      setOpaqueText(notice, message);
      if (message) notice.focus({ preventScroll: false });
    }
    function paint(next: SecurityOverview) {
      state = next;
      setMessageHtml(host, securityHtml(next, t));
      bind(host, next, t);
      bindSpending(host, next, m);
      mountDevices(host, t, signal);
      void mountGitAccess(host, t, signal);
      clearTimeout(timer);
      if (next.trialUntil)
        timer = setTimeout(() => void perform("refresh"), Math.max(1000, next.trialUntil - Date.now() + 500));
    }
    async function perform(action: string) {
      if (busy || signal.aborted) return;
      const code = host.querySelector<HTMLElement>("[data-code]");
      if (action === "dismiss") {
        code?.remove();
        return;
      }
      if (code && !code.hidden) return;
      const cmd = state && command(host, state, action);
      const spending = state?.spending && spendCommand(host, action);
      if ((spending || (cmd && cmd.action !== "preview")) && !window.confirm(t("settings.securityReview"))) return;
      busy = true;
      host.setAttribute("aria-busy", "true");
      report(t("settings.securityBusy"));
      try {
        if (spending && state?.spending) {
          await requestJson(path, { method: "POST", body: { revision: state.spending.revision, spending }, signal });
        } else if (cmd && state) {
          const response = await requestJson<{ allowed?: boolean; recoveryCode?: string }>(path, {
            method: "POST",
            body: { revision: state.revision, command: cmd },
            signal,
          });
          if (signal.aborted) return;
          if (cmd.action === "preview")
            return report(t(response.allowed ? "settings.securityAllowed" : "settings.securityDenied"));
          if (response.recoveryCode && code) {
            state.revision++;
            state.recoveryReady = true;
            code.hidden = false;
            setOpaqueText(code.querySelector("code")!, response.recoveryCode);
            report(t("settings.securityCode"));
            return;
          }
        }
        const next = await requestJson<SecurityOverview>(path, { cache: "no-store", signal });
        if (signal.aborted) return;
        paint(next);
        report(cmd || spending ? t("settings.securitySaved") : "");
      } catch (error) {
        if (!signal.aborted)
          report(
            t(
              hasJsonErrorStatus(error, 409)
                ? "settings.securityConflict"
                : hasJsonErrorStatus(error, 400)
                  ? "settings.securityInvalid"
                  : "settings.securityError",
            ),
          );
      } finally {
        if (!signal.aborted) {
          busy = false;
          host.removeAttribute("aria-busy");
        }
      }
    }
    setMessageHtml(
      host,
      `<p data-result role="status" tabindex="-1"></p><button class="wb-button" data-sec="refresh">${m("Refresh")}</button>`,
    );
    host.addEventListener(
      "click",
      (event) => {
        const action =
          event.target instanceof Element ? event.target.closest<HTMLElement>("[data-sec]")?.dataset.sec : null;
        if (action === "dismiss") {
          host.querySelector("[data-code]")?.remove();
          void perform("refresh");
        } else if (action) void perform(action);
      },
      { signal },
    );
    void perform("refresh");
  }
  return { show, hide };
}
