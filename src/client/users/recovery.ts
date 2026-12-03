import type { MessageId, Translate } from "../../shared/i18n/messages.js";
import { validAdministratorPassword } from "../../shared/password-policy.js";
import { getBrowserI18n } from "../i18n/index.js";
import { usersRequest } from "./api.js";
import { createRecoveryView, type RecoveryPhase } from "./recovery-view.js";

const storageKey = "panda-force-password-recovery";
const recoveryPath = "/reset-password";
const passwordPath = "/reset-password/new";
const draftLifetime = 600_000;

interface RecoveryDraft {
  identifier: string;
  challengeId: string;
  verificationId: string;
  resendAt: number;
  expiresAt: number;
  autoSend: boolean;
}

function readDraft(): RecoveryDraft {
  const draft: RecoveryDraft = {
    identifier: "",
    challengeId: "",
    verificationId: crypto.randomUUID(),
    resendAt: 0,
    expiresAt: 0,
    autoSend: false,
  };
  try {
    const saved: Partial<RecoveryDraft> | null = JSON.parse(sessionStorage.getItem(storageKey) ?? "null");
    if (
      saved &&
      typeof saved.identifier === "string" &&
      saved.identifier.length <= 254 &&
      typeof saved.expiresAt === "number" &&
      Number.isFinite(saved.expiresAt) &&
      saved.expiresAt > Date.now()
    ) {
      draft.identifier = saved.identifier;
      draft.expiresAt = saved.expiresAt;
      if (typeof saved.challengeId === "string") draft.challengeId = saved.challengeId;
      if (typeof saved.verificationId === "string" && saved.verificationId) draft.verificationId = saved.verificationId;
      if (typeof saved.resendAt === "number" && Number.isFinite(saved.resendAt)) draft.resendAt = saved.resendAt;
      draft.autoSend = saved.autoSend === true;
    }
  } catch {}
  return draft;
}

function discardDraft() {
  try {
    sessionStorage.removeItem(storageKey);
  } catch {}
}

/** Persist only the account and challenge reference. Codes, grants and passwords stay in memory. */
export function beginPasswordRecovery(identifier = "", autoSend = false) {
  try {
    sessionStorage.setItem(storageKey, JSON.stringify({ identifier, autoSend, expiresAt: Date.now() + draftLifetime }));
  } catch {}
  location.assign(recoveryPath);
}

function showPath(next: string, replace = false) {
  if (location.pathname !== next) history[replace ? "replaceState" : "pushState"]({}, "", next);
}

export function createPasswordRecovery(
  t: Translate,
  form: HTMLFormElement,
  status: HTMLElement,
  title: HTMLElement,
  description: HTMLElement,
  showComplete: (complete: boolean) => void,
) {
  let draft = readDraft();
  let previousChallenge: Pick<RecoveryDraft, "challengeId" | "verificationId"> | undefined;
  let phase: RecoveryPhase = draft.challengeId ? "code" : "identify";
  let code = "",
    grant = "",
    password = "",
    confirm = "";
  let busy = false,
    disposed = false,
    epoch = 0;
  let feedback: MessageId | null = draft.challengeId ? "users.codeRequested" : null;
  let failure = "";
  const view = createRecoveryView(
    t,
    form,
    status,
    title,
    description,
    showComplete,
    () => ({ phase, busy, resendAt: draft.resendAt, feedback, failure }),
    {
      submit: (value) => {
        if (!busy && !disposed) void submit(value);
      },
      changeAccount,
      resend: () => {
        void requestCode(draft.identifier);
      },
      editIdentifier(value) {
        draft.identifier = value;
      },
      editPassword(name, value) {
        if (name === "password") password = value;
        else confirm = value;
      },
      editCode(value) {
        code = value;
        failure = "";
        view.updateNotice();
      },
      canSubmitCode: () => !disposed && !busy && phase === "code" && code.length === 6,
    },
  );

  function render() {
    epoch++;
    view.render({ identifier: draft.identifier, password, confirm, code });
  }

  function clearSecrets() {
    code = grant = password = confirm = "";
  }

  function changeAccount() {
    if (busy || disposed) return;
    clearSecrets();
    discardDraft();
    previousChallenge = { challengeId: draft.challengeId, verificationId: draft.verificationId };
    draft = { ...draft, challengeId: "", verificationId: crypto.randomUUID(), resendAt: 0, autoSend: false };
    phase = "identify";
    failure = "";
    feedback = null;
    showPath(recoveryPath);
    render();
  }

  async function send<T>(
    action: "request" | "verify" | "accept",
    body: unknown,
    pending: MessageId,
    apply: (result: T) => void,
  ) {
    const generation = epoch;
    const active = () => !disposed && generation === epoch;
    busy = true;
    feedback = pending;
    failure = "";
    view.update();
    try {
      const result = await usersRequest<T>(
        t,
        `/api/local-users/reset/${action}`,
        "POST",
        body,
        AbortSignal.timeout(35000),
      );
      if (!active()) return;
      apply(result);
      busy = false;
      render();
    } catch (error) {
      if (!active()) return;
      feedback = null;
      failure = error instanceof Error ? error.message : t("users.unavailable");
      if (action === "verify") view.selectCode();
    } finally {
      if (active()) {
        busy = false;
        view.update();
      }
    }
  }

  async function requestCode(identifier: string) {
    if (disposed || busy || (phase === "code" && draft.resendAt > Date.now())) return;
    await send<{ challengeId: string; retryAfter: number }>(
      "request",
      { identifier },
      "users.sendingCode",
      (result) => {
        // The server can return a challenge the user just left during the cooldown.
        const prior = previousChallenge ?? draft;
        previousChallenge = undefined;
        draft = {
          identifier,
          challengeId: result.challengeId,
          verificationId: result.challengeId === prior.challengeId ? prior.verificationId : crypto.randomUUID(),
          resendAt: Date.now() + result.retryAfter * 1000,
          expiresAt: Date.now() + draftLifetime,
          autoSend: false,
        };
        try {
          sessionStorage.setItem(storageKey, JSON.stringify(draft));
        } catch {}
        clearSecrets();
        phase = "code";
        feedback = "users.codeRequested";
        showPath(recoveryPath, true);
      },
    );
  }

  async function submit(identifier?: string) {
    if (phase === "identify") {
      draft.identifier = (identifier ?? draft.identifier).trim();
      await requestCode(draft.identifier);
    } else if (phase === "code") {
      if (!/^[0-9]{6}$/.test(code)) {
        failure = t("users.invalidCode");
        view.updateNotice();
        return;
      }
      await send<{ token: string }>(
        "verify",
        { challengeId: draft.challengeId, code, verificationId: draft.verificationId },
        "users.checkingCode",
        ({ token }) => {
          grant = token;
          phase = "password";
          feedback = "users.codeVerified";
          showPath(passwordPath);
        },
      );
    } else if (phase === "password") {
      const invalid =
        password !== confirm
          ? "auth.passwordsDoNotMatch"
          : validAdministratorPassword(password)
            ? null
            : "users.passwordPolicy";
      if (invalid) {
        failure = t(invalid);
        view.updateNotice();
        return;
      }
      await send("accept", { token: grant, password }, "users.savingPassword", () => {
        clearSecrets();
        phase = "complete";
        feedback = null;
        draft.challengeId = "";
        showPath(recoveryPath, true);
        discardDraft();
      });
    }
  }

  const popstate = () => {
    if (location.pathname === passwordPath && grant) phase = "password";
    else phase = draft.challengeId ? "code" : "identify";
    busy = false;
    failure = "";
    feedback = null;
    render();
  };
  window.addEventListener("popstate", popstate);
  const unsubscribe = getBrowserI18n().subscribe(() => {
    if (!disposed && !busy) render();
  });
  const timer = setInterval(view.update, 1000);
  showPath(recoveryPath, true);
  render();
  if (draft.autoSend && draft.identifier) void requestCode(draft.identifier);
  return () => {
    disposed = true;
    epoch++;
    clearSecrets();
    clearInterval(timer);
    unsubscribe();
    window.removeEventListener("popstate", popstate);
    view.dispose();
  };
}
