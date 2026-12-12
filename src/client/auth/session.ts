import type { Translate } from "../../shared/i18n/messages.js";
import { isRecord } from "../../shared/records.js";
import { readJsonResponse } from "../core/http-json.js";
import { findElement } from "../core/dom.js";
import { stepUp } from "../login-security/verification.js";
import { observeAuthentication, observeVerification } from "../core/http-client.js";
import { getBrowserI18n, localizeText } from "../i18n/index.js";
import { createLifecycle } from "../core/lifecycle.js";
type SessionCondition = "authenticated" | "expired" | "unavailable";
type SessionCheck = (options?: { force?: boolean }) => Promise<Record<string, unknown> | void>;
interface SessionHandle {
  check: SessionCheck;
  dispose(): void;
}
interface SessionStatus {
  authMode: string;
  loginUrl?: string;
  identity?: { username?: string; account?: string };
}
interface SessionOptions {
  translate?: Translate;
  i18n?: Pick<ReturnType<typeof getBrowserI18n>, "subscribe">;
}
type SessionCleanup = { waitUntil(promise: Promise<void>): void };

const sessions = new WeakMap<Document, SessionHandle>();

const CHECK_INTERVAL_MS = 5 * 60_000;
const CHECK_TIMEOUT_MS = 20_000;
const NOTICE_DELAY_MS = 15_000;

export function installPandaForceSession(
  status: SessionStatus,
  { translate: t = getBrowserI18n().t, i18n }: SessionOptions = {},
): SessionHandle {
  const existing = sessions.get(document);
  if (existing) return existing;
  const lifecycle = createLifecycle();
  const originalFetch = globalThis.fetch.bind(globalThis);
  let checking: ReturnType<SessionCheck> | null = null,
    navigating = false,
    timer: ReturnType<typeof setTimeout> | null = null,
    notice: HTMLElement | null = null,
    condition: SessionCondition = "authenticated",
    lastCheck = -Infinity,
    lastVerifiedAt = Date.now(),
    failures = 0,
    firstFailureAt: number | null = null,
    controller: AbortController | null = null,
    suspended = false;

  const paused = () => suspended || document.visibilityState === "hidden" || navigator.onLine === false;
  const clearTimer = () => {
    if (timer !== null) clearTimeout(timer);
    timer = null;
  };
  const schedule = () => {
    clearTimer();
    if (paused() || navigating) return;
    const delay =
      condition === "expired"
        ? 30_000
        : failures
          ? Math.min(2000 * 2 ** Math.min(failures - 1, 5), 60_000)
          : Math.max(1000, CHECK_INTERVAL_MS - (Date.now() - lastVerifiedAt));
    timer = setTimeout(() => void check({ force: true }), delay);
  };
  const pause = () => {
    clearTimer();
    controller?.abort("session-check-paused");
    failures = 0;
    firstFailureAt = null;
  };

  function render() {
    if (condition === "authenticated") {
      if (notice) notice.hidden = true;
      return;
    }
    if (!notice) {
      notice = document.createElement("aside");
      notice.id = "pandaSessionNotice";
      notice.className = "panda-session-notice";
      notice.setAttribute("role", "status");
      notice.setAttribute("aria-live", "polite");
      const message = document.createElement("span"),
        button = document.createElement("button");
      message.className = "panda-session-message";
      button.type = "button";
      button.onclick = () => void reconnect();
      notice.append(message, button);
      document.body.append(notice);
    }
    const expired = condition === "expired";
    notice.hidden = false;
    notice.dataset.status = condition;
    localizeText(
      findElement("span", notice),
      expired
        ? status.loginUrl || status.authMode === "idaas"
          ? "common.applicationSessionExpired"
          : "common.yourSignInHasExpiredYourPageAndDraftAre"
        : "common.signInVerificationIsTemporarilyUnavailableRetryingInTheBackground",
      undefined,
      t,
    );
    localizeText(findElement("button", notice), expired ? "common.signInAgain" : "common.retry", undefined, t);
  }

  async function reconnect() {
    if (navigating) return;
    await check({ force: true });
    if (condition !== "expired" || navigating) return;
    dispatchEvent(new Event("panda-force:before-login"));
    navigating = true;
    const current = location.pathname + location.search + location.hash;
    const login = new URL(status.loginUrl || (status.authMode === "idaas" ? "/auth/login" : current), location.origin);
    if (login.origin !== location.origin) {
      navigating = false;
      return;
    }
    if (status.loginUrl || status.authMode === "idaas") login.searchParams.set("returnTo", current);
    location.assign(login.href);
  }

  function setCondition(value: SessionCondition) {
    // A network error cannot turn confirmed expiry back into an uncertain state.
    if (condition === "expired" && value === "unavailable") return;
    const recovered = condition === "expired" && value === "authenticated";
    condition = value;
    render();
    if (recovered) dispatchEvent(new Event("panda-force:authenticated"));
  }

  function check({ force = false } = {}): ReturnType<SessionCheck> {
    if (navigating || paused()) return Promise.resolve();
    if (checking) return checking;
    if (!force && Date.now() - lastCheck < 5000) return Promise.resolve();
    lastCheck = Date.now();
    clearTimer();
    const requestController = new AbortController();
    controller = requestController;
    const timeout = setTimeout(() => requestController.abort("session-check-timeout"), CHECK_TIMEOUT_MS);
    checking = originalFetch("/api/auth/status", {
      cache: "no-store",
      redirect: "error",
      signal: requestController.signal,
    })
      .then(async (response) => {
        if (!response.ok) throw new Error("Sign-in verification unavailable");
        const current = await readJsonResponse(response);
        if (!isRecord(current) || current.authMode !== status.authMode || typeof current.authenticated !== "boolean")
          throw new Error("Invalid sign-in status");
        failures = 0;
        firstFailureAt = null;
        lastVerifiedAt = Date.now();
        setCondition(current.authenticated ? "authenticated" : "expired");
        return current;
      })
      .catch(() => {
        if (paused() || requestController.signal.reason === "session-check-paused") return;
        failures++;
        firstFailureAt ??= Date.now();
        // Only the notice is delayed; protected requests still require server authentication.
        if (failures >= 3 && Date.now() - firstFailureAt >= NOTICE_DELAY_MS) setCondition("unavailable");
      })
      .finally(() => {
        clearTimeout(timeout);
        controller = null;
        checking = null;
        schedule();
      });
    return checking;
  }

  const unverify = observeVerification((reason, reference) => stepUp(t, reason, reference));
  const unobserve = observeAuthentication(check);
  lifecycle.on(globalThis, "panda-force:reauthenticate", () => void reconnect());
  const resume = () => {
    schedule();
    if (Date.now() - lastVerifiedAt >= 60_000) void check({ force: true });
  };
  schedule();
  lifecycle.on(globalThis, "pagehide", () => {
    suspended = true;
    pause();
  });
  lifecycle.on(globalThis, "pageshow", (event) => {
    if (event.persisted) {
      suspended = false;
      resume();
    }
  });
  lifecycle.on(globalThis, "online", resume);
  lifecycle.on(globalThis, "offline", pause);
  lifecycle.on(document, "visibilitychange", () => {
    if (document.visibilityState === "visible") resume();
    else pause();
  });
  const unsubscribeLocale = i18n?.subscribe(render);

  const button = document.createElement("button");
  button.type = "button";
  button.id = "pandaLogout";
  button.className = "wb-button";
  localizeText(
    button,
    "common.logoutIdentity",
    { account: status.identity?.username || status.identity?.account || "PandaForce" },
    t,
  );
  let logoutRequest: Promise<void> | null = null;
  async function signOut() {
    const response = await originalFetch("/api/auth/logout", { method: "POST" });
    if (!response.ok) throw new Error("Unable to sign out");
    const pendingCleanup: Promise<void>[] = [];
    dispatchEvent(
      new CustomEvent<SessionCleanup>("panda-force:logged-out", {
        detail: { waitUntil: (promise) => pendingCleanup.push(promise) },
      }),
    );
    await Promise.allSettled(pendingCleanup);
    navigating = true;
    location.assign(status.authMode === "idaas" ? "/auth/logged-out" : "/");
  }
  function requestLogout() {
    if (!logoutRequest) {
      button.disabled = true;
      logoutError.hidden = true;
      logoutRequest = signOut().catch((error) => {
        logoutRequest = null;
        button.disabled = false;
        throw error;
      });
    }
    return logoutRequest;
  }
  const logoutError = document.createElement("p");
  logoutError.hidden = true;
  logoutError.setAttribute("role", "alert");
  localizeText(logoutError, "shell.logoutFailed", undefined, t);
  button.onclick = () => {
    void requestLogout().catch(() => {
      logoutError.hidden = false;
    });
  };
  lifecycle.on(document, "panda-force:sign-out", (event: CustomEvent<SessionCleanup>) => {
    if (event instanceof CustomEvent) event.detail.waitUntil(requestLogout());
  });
  findElement('[data-settings-content="profile"] .wb-card')?.append(button, logoutError);
  const handle = {
    check,
    dispose() {
      suspended = true;
      pause();
      lifecycle.dispose();
      unobserve();
      unverify();
      unsubscribeLocale?.();
      notice?.remove();
      button.remove();
      logoutError.remove();
      sessions.delete(document);
    },
  };
  sessions.set(document, handle);
  if (globalThis.__pandaForceTest) globalThis.__pandaForceCheckAuth = check;
  return handle;
}
