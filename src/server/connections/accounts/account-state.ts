import type { SocialAccount, SocialAccountInput, SocialAccountUpdate } from "../../../shared/connections/accounts.js";
import type { OAuthAttemptTarget } from "../oauth/attempt-policy.js";
import { OAuthError } from "../../security/oauth/errors.js";
import type { OAuthAccount, OAuthTokens } from "../oauth/ports.js";
import { ConnectionError } from "../errors.js";
import { accountInput } from "./input.js";
import type { AccountApplication, StoredSocialAccount } from "./ports.js";
import type { AccountTokenTarget } from "./token-port.js";

type ProtectedConfiguration = Pick<StoredSocialAccount, "configuration" | "configurationId" | "secret">;

export const configurationBinding = (ownerId: string, connectionId: string) => ({
  ownerId,
  connectionId,
  connectorId: "oauth-app",
});
export const tokenBinding = (ownerId: string, connection: SocialAccount) => ({
  ownerId,
  connectionId: connection.id,
  connectorId: connection.provider,
});

function publicApplication(application: AccountApplication) {
  return {
    clientId: application.clientId,
    callbackUrl: application.callbackUrl,
    confidential: Boolean(application.clientSecret),
  };
}

export function newSocialAccount(
  ownerId: string,
  input: SocialAccountInput,
  protection: ProtectedConfiguration,
  now: number,
): StoredSocialAccount {
  return {
    ownerId,
    ...protection,
    credentialRevision: 0,
    connection: {
      id: input.id,
      projectId: input.projectId,
      name: input.name,
      provider: input.provider,
      version: 1,
      enabled: true,
      createdAt: now,
      updatedAt: now,
      application: publicApplication(input.application),
    },
  };
}

export function updateSocialAccount(
  current: StoredSocialAccount,
  input: SocialAccountUpdate,
  protection: ProtectedConfiguration,
  credentialRevision: number,
  invalidate: boolean,
): StoredSocialAccount {
  const connection = {
    ...current.connection,
    name: input.name,
    enabled: input.enabled,
    ...(input.application ? { application: publicApplication(input.application) } : {}),
  };
  if (invalidate) delete connection.grant;
  return { ...current, ...protection, credentialRevision, connection };
}

export function authorizationTarget(
  ownerId: string,
  connectionId: string,
  value: StoredSocialAccount,
): OAuthAttemptTarget {
  const connection = value.connection;
  if (!connection.enabled) throw new OAuthError("authorizationRejected");
  return {
    ownerId,
    projectId: connection.projectId,
    connectionId,
    connectionVersion: connection.version,
    providerId: connection.provider,
    configuration: value.configuration,
  };
}

export function assertAuthorizationTarget(actual: OAuthAttemptTarget, expected: OAuthAttemptTarget) {
  if (
    actual.projectId !== expected.projectId ||
    actual.connectionVersion !== expected.connectionVersion ||
    actual.providerId !== expected.providerId ||
    actual.configuration !== expected.configuration
  )
    throw new OAuthError("authorizationRejected");
}

export function savedOAuthApplication(value: StoredSocialAccount, target: OAuthAttemptTarget, application: unknown) {
  return accountInput({
    id: target.connectionId,
    projectId: target.projectId,
    name: value.connection.name,
    provider: value.connection.provider,
    application,
  }).application;
}

export function tokenTarget(target: OAuthAttemptTarget, value: StoredSocialAccount): AccountTokenTarget {
  const connection = value.connection;
  if (!connection.account || !connection.grant || connection.grant.credentialRevision !== value.credentialRevision)
    throw new OAuthError("authorizationRejected");
  return {
    ...target,
    accountId: connection.account.id,
    credentialRevision: value.credentialRevision,
    scopes: [...connection.grant.scopes],
  };
}

/** Verify the locked account before writing a new credential. */
export function assertAccountAcceptance(
  current: StoredSocialAccount,
  attempt: OAuthAttemptTarget,
  account: OAuthAccount,
) {
  if (
    current.configuration !== attempt.configuration ||
    current.connection.provider !== attempt.providerId ||
    current.connection.projectId !== attempt.projectId
  )
    throw new OAuthError("authorizationRejected");
  if (current.connection.account && current.connection.account.id !== account.id)
    throw new ConnectionError("targetChanged", 409);
}

export function acceptSocialAccount(
  current: StoredSocialAccount,
  account: OAuthAccount,
  grant: Pick<OAuthTokens, "expiresAt" | "scopes">,
  revision: number,
): StoredSocialAccount {
  return {
    ...current,
    credentialRevision: revision,
    connection: {
      ...current.connection,
      account: { ...account },
      grant: { expiresAt: grant.expiresAt, scopes: [...grant.scopes], credentialRevision: revision },
    },
  };
}
