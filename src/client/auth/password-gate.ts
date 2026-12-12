import { proof } from "../login-security/verification.js";
import { MIN_ADMINISTRATOR_PASSWORD_LENGTH, validAdministratorPassword } from "../../shared/password-policy.js";
import type { MessageId, Translate } from "../../shared/i18n/messages.js";
import { errorMessage } from "../../shared/errors.js";
import { requireElement as $ } from "../core/dom.js";
import { decodeJsonResponse } from "../core/http-json.js";
import { errorText, localizeAttribute, localizeText, setMessageHtml, setOpaqueText } from "../i18n/index.js";
import { pandaInterfaceMark } from "../startup/panda-brand.js";
import { showEmailOnboarding } from "../users/onboarding.js";
import {
  browserSessionReady,
  passwordMode,
  postPasswordCredentials,
  readBrowserAuthStatus,
  type BrowserAuthStatus,
  type PasswordMode,
} from "./status.js";

const actions = {
  setup: { ready: "common.createAdministrator", pending: "common.creatingAdministrator" },
  migrate: { ready: "common.saveAndContinue", pending: "goals.saving" },
  login: { ready: "common.logIn", pending: "common.loggingIn" },
} as const satisfies Record<PasswordMode, { ready: MessageId; pending: MessageId }>;

const descriptions = {
  setup: {
    step: "common.firstTimeSetup",
    title: "common.createYourAdministrator",
    hint: "common.setUpYourAccountToMakeThisWorkspaceYours",
    label: "common.administratorSetup",
  },
  migrate: {
    step: "common.oneLastStep",
    title: "common.completeYourAdministratorAccount",
    hint: "common.yourExistingPasswordIsVerifiedChooseAUsernameToFinish",
    label: "common.completeAdministratorSetup",
  },
  login: {
    step: "common.yourWorkspace",
    title: "common.welcomeBack",
    hint: "common.signInToContinueToYourWorkspace",
    label: "common.pandaforceLogin",
  },
} as const;

const installConflict = "auth.anAdministratorAccountAlreadyExistsLogInToContinue";

function field(id: string, element: HTMLInputElement, visible: boolean) {
  $(id).hidden = !visible;
  element.disabled = !visible;
  element.required = visible;
}

/** Owns one credential submission and the form transitions confirmed by the server. */
export class PasswordGate {
  private readonly elements = {
    gate: $("#passwordGate"),
    form: $("#passwordLoginForm"),
    password: $("#passwordInput"),
    confirmation: $("#passwordConfirmInput"),
    username: $("#usernameInput"),
    code: $("#installationCodeInput"),
    button: $("#passwordLoginButton"),
    error: $("#passwordError"),
    visibility: $("#passwordVisibility"),
  };
  private submitting = false;
  private forgot?: HTMLButtonElement;

  constructor(
    private readonly t: Translate,
    private status: BrowserAuthStatus,
    private readonly verified: (status: BrowserAuthStatus) => Promise<void>,
  ) {}

  open() {
    const { gate, form, password, visibility } = this.elements;
    setMessageHtml($("#passwordCodexMark"), pandaInterfaceMark("password-panda-mark"));
    visibility.onclick = () => this.setPasswordVisible(password.type === "password");
    form.onsubmit = (event) => {
      event.preventDefault();
      void this.submit();
    };
    gate.hidden = false;
    this.configure();
    if (this.status.passwordResetAvailable && !this.status.setupRequired) {
      const forgot = document.createElement("button");
      forgot.type = "button";
      forgot.className = "auth-field-hint";
      forgot.dataset.forgotPassword = "";
      localizeText(forgot, "users.forgotPassword", undefined, this.t);
      form.after(forgot);
      this.forgot = forgot;
      forgot.onclick = () => {
        if (this.submitting) return;
        this.clearSecrets();
        void showEmailOnboarding(this.t, "forgot");
      };
    }
  }

  private setPasswordVisible(visible: boolean) {
    const { password, visibility } = this.elements;
    password.type = visible ? "text" : "password";
    visibility.setAttribute("aria-pressed", String(visible));
    localizeAttribute(
      visibility,
      "aria-label",
      visible ? "common.hidePassword" : "common.showPassword",
      undefined,
      this.t,
    );
  }

  private configure() {
    const { gate, password, confirmation, username, code, button } = this.elements;
    const mode = passwordMode(this.status);
    const setup = mode === "setup";
    const administrator = mode !== "login";
    const needsUsername = administrator || this.status.usernameRequired;
    const { step, title, hint, label } = descriptions[mode];
    localizeText($("#passwordStep"), step, undefined, this.t);
    localizeText($("#passwordTitle"), title, undefined, this.t);
    localizeText(
      $("#passwordDescription"),
      mode === "login" && this.status.migrationRequired
        ? "common.signInWithYourExistingPasswordToCompleteAdministratorSetup"
        : hint,
      undefined,
      this.t,
    );
    localizeAttribute(gate, "aria-label", label, undefined, this.t);
    field("#usernameField", username, needsUsername);
    username.maxLength = administrator ? 64 : 254;
    if (administrator && !username.value) username.value = "admin";
    localizeText(
      $("#usernameLabel"),
      administrator ? "common.administratorUsername" : "users.usernameOrEmail",
      undefined,
      this.t,
    );
    field("#passwordField", password, mode !== "migrate");
    field("#passwordConfirmField", confirmation, setup);
    confirmation.hidden = !setup;
    field("#installationCodeField", code, setup && this.status.installationCodeRequired);
    $("#passwordHint").hidden = !setup;
    localizeAttribute(password, "placeholder", setup ? "common.newPassword" : "common.password", undefined, this.t);
    password.autocomplete = setup ? "new-password" : "current-password";
    password.minLength = setup ? MIN_ADMINISTRATOR_PASSWORD_LENGTH : 0;
    this.setPasswordVisible(false);
    localizeText(button, actions[mode].ready, undefined, this.t);
    const focus = setup && this.status.installationCodeRequired ? code : needsUsername ? username : password;
    requestAnimationFrame(() => {
      if (!gate.hidden && mode === passwordMode(this.status)) focus.focus();
    });
  }

  private validate(mode: PasswordMode) {
    const { username, password, confirmation } = this.elements;
    if (mode !== "login" && !/^[a-z0-9][a-z0-9._@-]{2,63}$/i.test(username.value.trim()))
      throw new Error(this.t("auth.use364LettersNumbersDotsUnderscoresOrHyphensFor"));
    if (mode === "setup" && !validAdministratorPassword(password.value)) throw new Error(this.t("auth.passwordPolicy"));
    if (mode === "setup" && password.value !== confirmation.value) throw new Error(this.t("auth.passwordsDoNotMatch"));
  }

  private clearSecrets() {
    const { password, confirmation, code } = this.elements;
    password.value = confirmation.value = code.value = "";
  }

  private async applyStatus(status: BrowserAuthStatus) {
    this.status = status;
    if (browserSessionReady(status)) await this.verified(status);
    else this.configure();
  }

  private async recoverDelivery(mode: PasswordMode, username: string) {
    const current = await readBrowserAuthStatus(this.t).catch(() => undefined);
    if (!current || current.authMode !== this.status.authMode) return false;
    const sameAccount =
      browserSessionReady(current) &&
      !!username &&
      current.identity?.username?.trim().toLowerCase() === username.trim().toLowerCase();
    const legacyMigration =
      mode === "login" &&
      this.status.migrationRequired &&
      !this.status.usernameRequired &&
      passwordMode(current) === "migrate";
    if (sameAccount || legacyMigration) {
      this.clearSecrets();
      await this.applyStatus(current);
      return true;
    }
    if (passwordMode(current) !== mode) {
      this.clearSecrets();
      this.status = current;
      this.configure();
      throw new Error(this.t(mode === "setup" ? installConflict : "auth.authenticationRequired"));
    }
    return false;
  }

  private async send(mode: PasswordMode) {
    const { username, password, code } = this.elements;
    const submittedName = username.disabled ? "" : username.value;
    let response: Response;
    try {
      response = await postPasswordCredentials(mode, {
        username: username.value,
        password: password.value,
        installationCode: code.value,
      });
    } catch {
      if (await this.recoverDelivery(mode, submittedName)) return;
      throw new Error(this.t("errors.authenticationIsTemporarilyUnavailablePleaseRetry"));
    }
    if (mode === "login" && response.status === 428) {
      try {
        const extra = await proof(this.t, await response.json());
        response = await postPasswordCredentials(mode, {
          username: submittedName,
          password: password.value,
          installationCode: "",
          ...extra,
        });
      } catch {
        throw Error(this.t("auth.verificationFailed"));
      }
    }
    if (response.status === 409) {
      this.clearSecrets();
      this.status = await readBrowserAuthStatus(this.t);
      this.configure();
      throw new Error(this.t(installConflict));
    }
    if (!response.ok) {
      if ((response.status === 408 || response.status >= 500) && (await this.recoverDelivery(mode, submittedName)))
        return;
      const data: unknown = await decodeJsonResponse(response).catch(() => ({}));
      throw new Error(errorText(data, this.t, "errors.unableToLogIn"));
    }
    this.clearSecrets();
    const status = await readBrowserAuthStatus(this.t);
    await this.applyStatus(status);
    if (!status.authenticated || status.setupRequired) throw new Error(this.t("auth.authenticationRequired"));
    if (mode !== "login" && status.migrationRequired)
      throw new Error(this.t("errors.authenticationIsTemporarilyUnavailablePleaseRetry"));
  }

  private async submit() {
    const { gate, error, button, password, form } = this.elements;
    if (this.submitting || form.hidden || gate.hidden) return;
    const mode = passwordMode(this.status);
    error.hidden = true;
    this.submitting = true;
    try {
      this.validate(mode);
      button.disabled = true;
      if (this.forgot) this.forgot.disabled = true;
      form.setAttribute("aria-busy", "true");
      localizeText(button, actions[mode].pending, undefined, this.t);
      await this.send(mode);
    } catch (reason) {
      gate.hidden = false;
      $("#app").hidden = true;
      setOpaqueText(error, errorMessage(reason));
      error.hidden = false;
      if (mode === "login" && !password.disabled) password.select();
    } finally {
      this.submitting = false;
      button.disabled = false;
      if (this.forgot) this.forgot.disabled = false;
      form.removeAttribute("aria-busy");
      localizeText(button, actions[passwordMode(this.status)].ready, undefined, this.t);
    }
  }
}
