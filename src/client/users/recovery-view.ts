import type { MessageId, Translate } from "../../shared/i18n/messages.js";
import { escapeHtml as e } from "../../shared/html.js";
import { setMessageHtml, localizeText } from "../i18n/index.js";

export type RecoveryPhase = "identify" | "code" | "password" | "complete";

export interface RecoveryViewState {
  phase: RecoveryPhase;
  busy: boolean;
  resendAt: number;
  feedback: MessageId | null;
  failure: string;
}

interface RecoveryFields {
  identifier: string;
  code: string;
  password: string;
  confirm: string;
}

const phaseMessages = {
  identify: { title: "users.resetTitle", description: "users.recoveryIntro", submit: "users.sendCode" },
  code: { title: "users.enterCodeTitle", description: "users.codeInstructions", submit: "users.verifyContinue" },
  password: { title: "users.choosePassword", description: "users.passwordPolicy", submit: "users.setPassword" },
  complete: { title: "users.resetDoneTitle", description: "users.resetDone", submit: null },
} satisfies Record<RecoveryPhase, { title: MessageId; description: MessageId; submit: MessageId | null }>;

const field = (label: string, name: string, value: string, type: string) =>
  `<div class="auth-field"><label for="recovery-${name}">${e(label)}</label><input id="recovery-${name}" name="${name}" type="${type}" required maxlength="${type === "password" ? 256 : 254}" autocomplete="${type === "password" ? "new-password" : "username"}" value="${e(value)}"></div>`;

function renderFields(t: Translate, form: HTMLFormElement, phase: RecoveryPhase, fields: RecoveryFields) {
  const { identifier, code, password, confirm } = fields;
  const progress =
    phase !== "complete"
      ? `<p class="auth-recovery-steps">${e(t(phase === "password" ? "users.recoveryStepTwo" : "users.recoveryStepOne"))}</p>`
      : "";
  const identity = identifier ? `<p class="auth-recovery-identity" data-i18n-ignore>${e(identifier)}</p>` : "";
  setMessageHtml(
    form,
    progress +
      (phase === "identify"
        ? field(t("users.usernameOrEmail"), "identifier", identifier, "text") +
          `<button type="submit">${e(t("users.sendCode"))}</button>`
        : phase === "code"
          ? identity +
            `<div class="auth-field"><label for="recovery-code">${e(t("users.verificationCode"))}</label><div class="auth-code">${Array.from({ length: 6 }, (_, i) => `<span class="auth-code-cell" data-code-cell="${i}" aria-hidden="true"></span>`).join("")}<input class="auth-code-input" id="recovery-code" name="code" type="text" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{6}" maxlength="6" required aria-describedby="recovery-code-hint" value="${e(code)}"></div><p id="recovery-code-hint" class="auth-field-hint">${e(t("users.codeExpiry"))}</p></div><button type="submit">${e(t("users.verifyContinue"))}</button><div class="auth-recovery-actions"><button type="button" data-recovery-back>${e(t("users.changeAccount"))}</button><button type="button" data-recovery-resend></button></div>`
          : phase === "password"
            ? identity +
              field(t("common.newPassword"), "password", password, "password") +
              field(t("common.confirmPassword"), "confirm", confirm, "password") +
              `<button type="submit">${e(t("users.setPassword"))}</button>`
            : `<a class="auth-recovery-login auth-primary-action" href="/">${e(t("users.backToLogin"))}</a>`),
  );
}

interface RecoveryViewActions {
  submit(value: string | undefined): void;
  changeAccount(): void;
  resend(): void;
  editIdentifier(value: string): void;
  editPassword(name: "password" | "confirm", value: string): void;
  editCode(code: string): void;
  canSubmitCode(): boolean;
}

function bindCodeInput(
  form: HTMLFormElement,
  input: HTMLInputElement,
  actions: RecoveryViewActions,
  state: () => RecoveryViewState,
) {
  const cells = [...form.querySelectorAll<HTMLElement>("[data-code-cell]")];
  const paint = () => {
    const index = Math.min(5, input.selectionStart ?? input.value.length);
    for (const [i, cell] of cells.entries()) {
      cell.textContent = input.value[i] ?? "";
      cell.dataset.active = String(i === index);
    }
    input.setAttribute("aria-invalid", String(Boolean(state().failure)));
  };
  input.addEventListener("input", () => {
    input.value = input.value
      .normalize("NFKC")
      .replace(/[^0-9]/g, "")
      .slice(0, 6);
    actions.editCode(input.value);
    paint();
    if (actions.canSubmitCode())
      queueMicrotask(() => {
        if (input.isConnected && form.contains(input) && actions.canSubmitCode()) form.requestSubmit();
      });
  });
  for (const name of ["focus", "click", "keyup", "select"]) input.addEventListener(name, paint);
  input.addEventListener("pointerdown", (event) => {
    if (event.pointerType === "touch") return;
    const box = input.parentElement!.getBoundingClientRect();
    const index = Math.min(
      input.value.length,
      5,
      Math.max(0, Math.floor((event.clientX - box.left) / (box.width / 6))),
    );
    event.preventDefault();
    input.focus();
    input.setSelectionRange(index, Math.min(input.value.length, index + 1));
    paint();
  });
  return paint;
}

export function createRecoveryView(
  t: Translate,
  form: HTMLFormElement,
  status: HTMLElement,
  title: HTMLElement,
  description: HTMLElement,
  showComplete: (complete: boolean) => void,
  state: () => RecoveryViewState,
  actions: RecoveryViewActions,
) {
  form.before(status);
  let paintCode: (() => void) | undefined;

  function updateNotice() {
    const { feedback, failure, busy } = state();
    status.className = "auth-recovery-notice";
    status.hidden = !feedback && !failure;
    status.dataset.state = failure ? "error" : busy ? "pending" : "success";
    status.setAttribute("role", failure ? "alert" : "status");
    const text = failure || (feedback ? t(feedback) : "");
    if (status.textContent !== text) status.textContent = text;
    paintCode?.();
  }

  function update() {
    const { phase, busy, resendAt, feedback } = state();
    form.setAttribute("aria-busy", String(busy));
    for (const button of form.querySelectorAll<HTMLButtonElement>("button")) button.disabled = busy;
    const resend = form.querySelector<HTMLButtonElement>("[data-recovery-resend]");
    if (resend) {
      const remaining = Math.max(0, Math.ceil((resendAt - Date.now()) / 1000));
      resend.disabled = busy || remaining > 0;
      resend.textContent = remaining ? t("users.resendCountdown", { seconds: remaining }) : t("users.resendCode");
    }
    const submit = form.querySelector<HTMLButtonElement>('button[type="submit"]');
    const label = busy ? feedback : phaseMessages[phase].submit;
    if (submit && label) submit.textContent = t(label);
    updateNotice();
  }

  return {
    render(fields: RecoveryFields) {
      const { phase } = state();
      const labels = phaseMessages[phase];
      showComplete(phase === "complete");
      localizeText(title, labels.title, undefined, t);
      localizeText(description, labels.description, undefined, t);
      renderFields(t, form, phase, fields);

      const identifier = form.querySelector<HTMLInputElement>("#recovery-identifier");
      identifier?.addEventListener("input", () => actions.editIdentifier(identifier.value));
      form.onsubmit = (event) => {
        event.preventDefault();
        actions.submit(identifier?.value);
      };
      form.querySelector("[data-recovery-back]")?.addEventListener("click", actions.changeAccount);
      form.querySelector("[data-recovery-resend]")?.addEventListener("click", actions.resend);
      for (const name of ["password", "confirm"] as const) {
        const input = form.querySelector<HTMLInputElement>(`#recovery-${name}`);
        input?.addEventListener("input", () => actions.editPassword(name, input.value));
      }
      const codeInput = form.querySelector<HTMLInputElement>("#recovery-code");
      paintCode = codeInput ? bindCodeInput(form, codeInput, actions, state) : undefined;
      update();
      form.querySelector<HTMLElement>("input, .auth-recovery-login")?.focus();
    },
    update,
    updateNotice,
    selectCode() {
      const input = form.querySelector<HTMLInputElement>("#recovery-code");
      input?.focus();
      input?.select();
      paintCode?.();
    },
    dispose() {
      form.onsubmit = null;
      for (const input of form.querySelectorAll<HTMLInputElement>("#recovery-code, input[type=password]"))
        input.value = "";
      paintCode = undefined;
    },
  };
}
