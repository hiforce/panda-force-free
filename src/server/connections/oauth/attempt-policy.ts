import { createHash, randomUUID } from "node:crypto";
import type { AccountAuthorizationPhase } from "../../../shared/connections/accounts.js";
import type { SecretEnvelope } from "../credentials/ports.js";
import { OAuthError } from "../../security/oauth/errors.js";

export interface OAuthAttemptTarget {
  ownerId: string;
  projectId: string;
  connectionId: string;
  connectionVersion: number;
  providerId: string;
  configuration: string;
}
export type OAuthAttemptPhase = AccountAuthorizationPhase;
export interface OAuthAttempt extends OAuthAttemptTarget {
  id: string;
  createdAt: number;
  expiresAt: number;
  phase: OAuthAttemptPhase;
}
export interface StoredAttempt {
  record: string;
  phase: OAuthAttemptPhase;
  secret: string | null;
  expiresAt: number;
}
export function oauthStateHash(state: string) {
  if (!/^[A-Za-z0-9_-]{43}$/.test(state)) throw new OAuthError("invalidOAuthInput");
  return createHash("sha256").update(state).digest("hex");
}

export function reserveOAuthAttempt(target: OAuthAttemptTarget, clock: () => number): OAuthAttempt {
  const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
  if (
    !uuid.test(target.projectId) ||
    !uuid.test(target.connectionId) ||
    typeof target.ownerId !== "string" ||
    !target.ownerId ||
    target.ownerId.length > 256 ||
    /[\p{Cc}\p{Cs}]/u.test(target.ownerId) ||
    !/^[a-z][a-z0-9.-]{0,63}$/.test(target.providerId) ||
    !/^[a-f0-9]{64}$/.test(target.configuration) ||
    !Number.isSafeInteger(target.connectionVersion) ||
    target.connectionVersion < 1
  )
    throw new OAuthError("invalidOAuthInput");
  const now = clock();
  return {
    ownerId: target.ownerId,
    projectId: target.projectId,
    connectionId: target.connectionId,
    connectionVersion: target.connectionVersion,
    providerId: target.providerId,
    configuration: target.configuration,
    id: randomUUID(),
    createdAt: now,
    expiresAt: now + 600000,
    phase: "preparing",
  };
}

export function assertOAuthAttemptCapacity(total: number, owner: number) {
  if (total >= 1000 || owner >= 10) throw new OAuthError("authorizationRateLimited");
}

export function readOAuthAttempt(row: StoredAttempt | null, clock: () => number) {
  if (!row || row.expiresAt <= clock()) throw new OAuthError("authorizationExpired");
  const attempt = { ...JSON.parse(row.record), phase: row.phase } as OAuthAttempt;
  return { attempt, secret: row.secret ? (JSON.parse(row.secret) as SecretEnvelope) : null };
}

export function assertOAuthAttemptPhase(attempt: OAuthAttempt, phase: OAuthAttemptPhase) {
  if (attempt.phase !== phase) throw new OAuthError("authorizationConsumed");
}

export function oauthAttemptWithSecret(value: ReturnType<typeof readOAuthAttempt>, phase: "prepared" | "verifying") {
  assertOAuthAttemptPhase(value.attempt, phase);
  if (!value.secret) throw new OAuthError("authorizationConsumed");
  return { attempt: value.attempt, secret: value.secret };
}

export interface OAuthAccountBinding {
  id: string;
  version: number;
}

export function assertOAuthAccountBinding(value: OAuthAccountBinding, attempt: OAuthAttempt) {
  if (!value || value.id !== attempt.connectionId || !Number.isSafeInteger(value.version) || value.version < 1)
    throw new OAuthError("authorizationUnavailable");
}
