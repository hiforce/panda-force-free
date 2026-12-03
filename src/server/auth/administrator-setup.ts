import { randomBytes } from "node:crypto";
import { errorCode } from "../../shared/errors.js";
import { validAdministratorPassword } from "../../shared/password-policy.js";
import { config } from "../config.js";
import {
  createStoredAdministrator,
  saveStoredAdministrator,
  validAdministratorUsername,
} from "./administrator-store.js";
import { createPasswordSession, safeEqual } from "./security.js";
import type { AuthState } from "./state.js";

type SetupFailure = { status: 400 | 401 | 403 | 409 | 500; messageId: string };

export function createAdministratorSetup(authState: AuthState, refreshAdministrator: () => Promise<void>) {
  const installationCode = randomBytes(18).toString("base64url");
  const required = () => config.authMode !== "none" && !authState.secret;
  const migrationRequired = () => config.authMode !== "none" && Boolean(authState.secret) && !authState.administrator;

  async function install(
    input: { username: string; password: string; installationCode: unknown },
    codeRequired: () => boolean,
    authorizeExisting: () => Promise<boolean>,
  ): Promise<SetupFailure | { token: string }> {
    const fresh = required();
    if (authState.administrator || (!fresh && !migrationRequired()) || authState.setupInProgress)
      return { status: 409, messageId: "auth.setupUnavailable" };
    if (!validAdministratorUsername(input.username)) return { status: 400, messageId: "auth.usernamePolicy" };
    if (fresh && !validAdministratorPassword(input.password)) return { status: 400, messageId: "auth.passwordPolicy" };
    if (fresh && codeRequired() && !safeEqual(input.installationCode, installationCode))
      return { status: 403, messageId: "auth.installationCodeIncorrect" };
    if (!fresh && !(await authorizeExisting())) return { status: 401, messageId: "auth.existingPasswordRequired" };

    authState.setupInProgress = true;
    try {
      const credential = fresh ? input.password : authState.legacyCredential();
      if (!credential) throw new Error("Existing password credential is unavailable");
      const administrator = createStoredAdministrator(input.username, credential);
      if (authState.saveAdministrator) await authState.saveAdministrator(administrator);
      else saveStoredAdministrator(authState.administratorPath, administrator);
      authState.adoptAdministrator(administrator);
      if (!authState.secret) throw new Error("Authentication is not configured");
      return { token: createPasswordSession(authState.secret).token };
    } catch (error) {
      if (errorCode(error) === "EEXIST") {
        await refreshAdministrator();
        return { status: 409, messageId: "auth.setupUnavailable" };
      }
      console.error("[panda-force] administrator setup failed", error);
      return { status: 500, messageId: "auth.saveAdministratorFailed" };
    } finally {
      authState.setupInProgress = false;
    }
  }

  return {
    install,
    required,
    migrationRequired,
    installationCode: () => (required() ? installationCode : null),
  };
}
