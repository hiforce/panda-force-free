import type { Translate } from "../../shared/i18n/messages.js";
import { isRecord } from "../../shared/records.js";
import { request } from "../core/http-client.js";
import { readJsonResponse } from "../core/http-json.js";

type BrowserIdentity = { id?: string; username?: string; role?: string; account?: string };

export interface BrowserAuthStatus {
  authMode: string;
  authenticated: boolean;
  setupRequired: boolean;
  migrationRequired: boolean;
  usernameRequired: boolean;
  installationCodeRequired: boolean;
  passwordRequired: boolean;
  passwordResetAvailable: boolean;
  directoryScope: string;
  identity?: BrowserIdentity;
  loginUrl?: string;
}

const authTimeout = 20_000;
const unavailable = "errors.authenticationIsTemporarilyUnavailablePleaseRetry";

function optionalText(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

export function parseBrowserAuthStatus(value: unknown, directoryScope: string): BrowserAuthStatus {
  if (!isRecord(value) || typeof value.authenticated !== "boolean" || typeof value.authMode !== "string")
    throw new Error("Invalid browser authentication status");
  const identity = isRecord(value.identity) ? value.identity : undefined;
  return {
    authMode: value.authMode,
    authenticated: value.authenticated,
    setupRequired: value.setupRequired === true,
    migrationRequired: value.migrationRequired === true,
    usernameRequired: value.usernameRequired === true,
    installationCodeRequired: value.installationCodeRequired === true,
    passwordRequired: value.passwordRequired === true,
    passwordResetAvailable: value.passwordResetAvailable === true,
    directoryScope,
    loginUrl: optionalText(value.loginUrl),
    identity: identity && {
      ...identity,
      id: optionalText(identity.id),
      username: optionalText(identity.username),
      account: optionalText(identity.account),
      role: optionalText(identity.role),
    },
  };
}

export async function readBrowserAuthStatus(t: Translate): Promise<BrowserAuthStatus> {
  try {
    const response = await request("/api/auth/status", {
      cache: "no-store",
      signal: AbortSignal.timeout(authTimeout),
    });
    const status: unknown = await readJsonResponse(response);
    return parseBrowserAuthStatus(status, response.headers.get("x-panda-directory-scope") || "");
  } catch (error) {
    throw new Error(t(unavailable), { cause: error });
  }
}

export type PasswordMode = "setup" | "migrate" | "login";

export function browserSessionReady(status: BrowserAuthStatus) {
  return status.authenticated && !status.setupRequired && !status.migrationRequired;
}

export function passwordMode(status: BrowserAuthStatus): PasswordMode {
  if (status.setupRequired) return "setup";
  if (status.authenticated && status.migrationRequired) return "migrate";
  return "login";
}

interface Credentials {
  proof?: unknown;
  challenge?: string;
  username: string;
  password: string;
  installationCode: string;
}

export function postPasswordCredentials(mode: PasswordMode, input: Credentials): Promise<Response> {
  return request(mode === "login" ? "/api/auth/login" : "/api/auth/setup", {
    method: "POST",
    headers: { "content-type": "application/json" },
    signal: AbortSignal.timeout(authTimeout),
    body: JSON.stringify({
      username: input.username,
      proof: input.proof,
      challenge: input.challenge,
      password: mode === "migrate" ? undefined : input.password,
      installationCode: mode === "setup" ? input.installationCode : undefined,
    }),
  });
}
