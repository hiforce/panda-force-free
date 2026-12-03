import type { SecretEnvelope } from "../credentials/ports.js";
import type { OAuthAccountBinding, OAuthAttempt, OAuthAttemptTarget } from "./attempt-policy.js";

/** Tokens stay inside trusted connection services and encrypted persistence. */
export interface OAuthTokens {
  accessToken: string;
  refreshToken?: string;
  expiresAt: number;
  scopes: string[];
}
export interface OAuthAccount {
  id: string;
  username: string;
  name: string;
}
export interface OAuthProvider {
  readonly configuration: string;
  authorize(state: string, challenge: string): string;
  exchange(code: string, verifier: string): Promise<OAuthTokens>;
  refresh(tokens: OAuthTokens): Promise<OAuthTokens>;
  identity(tokens: OAuthTokens): Promise<OAuthAccount>;
}
export interface OAuthJsonTransport {
  request(url: string, init: RequestInit): Promise<Record<string, unknown>>;
}

export interface OAuthAttemptRecords {
  encryptedCount(): number;
  reserve(target: OAuthAttemptTarget): OAuthAttempt;
  prepare(
    owner: string,
    id: string,
    state: string,
    verifier: SecretEnvelope,
    validate: (attempt: OAuthAttempt) => void,
  ): OAuthAttempt;
  status(owner: string, id: string): OAuthAttempt;
  lookup(owner: string, state: string): OAuthAttempt;
  claim(
    owner: string,
    state: string,
    validate: (attempt: OAuthAttempt) => void,
  ): { attempt: OAuthAttempt; secret: SecretEnvelope };
  stage(owner: string, id: string, tokens: SecretEnvelope, validate: (attempt: OAuthAttempt) => void): OAuthAttempt;
  pending(owner: string, id: string): { attempt: OAuthAttempt; secret: SecretEnvelope };
  complete(owner: string, id: string, accept: (attempt: OAuthAttempt) => OAuthAccountBinding): OAuthAccountBinding;
  abandon(owner: string, id: string): void;
}
