import type { AwaitableStore } from "../../../shared/async-store.js";
import { StorageEvaluation, type StorageMode } from "../../../shared/storage/session.js";
import type { CredentialEncryption, CredentialMetadata, CredentialStore } from "../credentials/ports.js";
import { CredentialError } from "../../security/crypto/errors.js";
import { OAuthError } from "../../security/oauth/errors.js";
import type { OAuthTokens } from "../oauth/ports.js";
import { oauthTokenValue } from "../oauth/tokens.js";
import type { AccountTokenOwner, AccountTokenTarget, AccountTokenAccess } from "./token-port.js";

const binding = (target: AccountTokenTarget) => ({
  ownerId: target.ownerId,
  connectionId: target.connectionId,
  connectorId: target.providerId,
});

function requireScopes(scopes: readonly string[], available: readonly string[]) {
  if (scopes.some((scope) => !available.includes(scope))) throw new OAuthError("authorizationRejected");
}

function requireReady(state: CredentialMetadata["refreshState"]) {
  if (state !== "ready") throw new CredentialError(state === "pending" ? "refreshBusy" : "refreshFailed");
}

/** Preserves the persisted dispatch fence around remote refresh, identity checks and credential rotation. */
export class AccountTokens<M extends StorageMode = "sync"> {
  private readonly flow: StorageEvaluation<M>;

  constructor(
    private owners: AwaitableStore<AccountTokenOwner>,
    private secrets: AwaitableStore<Pick<CredentialStore, "get" | "acquire" | "dispatch" | "release">>,
    private cipher: CredentialEncryption,
    private now = Date.now,
    mode: M = "sync" as M,
  ) {
    this.flow = new StorageEvaluation(mode, "publication account token");
  }

  private current(target: AccountTokenTarget, scopes: readonly string[]) {
    return this.flow.step(this.owners.accessTarget(target.ownerId, target.connectionId), (next) => {
      if (
        next.projectId !== target.projectId ||
        next.connectionVersion !== target.connectionVersion ||
        next.providerId !== target.providerId ||
        next.configuration !== target.configuration ||
        next.accountId !== target.accountId ||
        next.credentialRevision !== target.credentialRevision
      )
        throw new CredentialError("credentialConflict");
      requireScopes(scopes, next.scopes);
      return this.flow.step(this.secrets.get(binding(next)), ({ metadata }) => {
        if (metadata.revision !== next.credentialRevision) throw new CredentialError("credentialConflict");
        return next;
      });
    });
  }

  private async read(target: AccountTokenTarget, scopes: readonly string[]) {
    const key = binding(target);
    const plain = await this.flow.step(this.current(target, scopes), () =>
      this.flow.step(this.secrets.get(key), (saved) => {
        requireReady(saved.metadata.refreshState);
        return this.cipher.open(key, saved.envelope);
      }),
    );
    return this.flow.step(this.current(target, scopes), () =>
      this.flow.step(this.secrets.get(key), ({ metadata }) => {
        if (metadata.refreshState !== "ready") throw new CredentialError("refreshBusy");
        if (plain.accountId !== target.accountId) throw new OAuthError("authorizationRejected");
        const tokens = oauthTokenValue(plain);
        requireScopes(scopes, tokens.scopes);
        return tokens;
      }),
    );
  }

  private async refresh(target: AccountTokenTarget, tokens: OAuthTokens, scopes: readonly string[]) {
    if (!tokens.refreshToken) throw new OAuthError("authorizationExpired");
    const provider = await this.owners.provider(target);
    const key = binding(target);
    const lease = await this.flow.step(this.current(target, scopes), () =>
      this.secrets.acquire(key, target.credentialRevision, 60000),
    );
    try {
      const currentTokens = await this.read(target, scopes);
      const next = oauthTokenValue(
        await this.flow.step(this.current(target, scopes), () =>
          this.flow.step(this.secrets.dispatch(key, lease), () => provider.refresh(currentTokens)),
        ),
      );
      if (next.expiresAt <= this.now() + 30000) throw new OAuthError("invalidOAuthResponse");
      const identity = await provider.identity(next);
      if (identity.id !== target.accountId) throw new OAuthError("authorizationRejected");
      const secret = await this.cipher.seal(key, { ...next, accountId: identity.id });
      await this.flow.step(this.current(target, scopes), () =>
        this.owners.rotate(target, lease, secret, { expiresAt: next.expiresAt, scopes: next.scopes }),
      );
    } finally {
      await this.secrets.release(key, lease);
    }
  }

  private readVersion(owner: string, id: string, version: number, scopes: readonly string[]) {
    return this.flow.step(this.owners.accessTarget(owner, id), async (target) => {
      if (target.connectionVersion !== version) throw new CredentialError("credentialConflict");
      return { target, tokens: await this.read(target, scopes) };
    });
  }

  async access(owner: string, id: string, version: number, scopes: readonly string[]): Promise<AccountTokenAccess> {
    let { target, tokens } = await this.readVersion(owner, id, version, scopes);
    if (tokens.expiresAt <= this.now() + 60000) {
      await this.refresh(target, tokens, scopes);
      ({ target, tokens } = await this.readVersion(owner, id, version, scopes));
    }
    const guard = () =>
      this.flow.run(() =>
        this.flow.step(this.current(target, scopes), () => {
          if (tokens.expiresAt <= this.now()) throw new OAuthError("authorizationExpired");
          return this.flow.step(this.secrets.get(binding(target)), ({ metadata }) => {
            requireReady(metadata.refreshState);
          });
        }),
      );
    return this.flow.step(guard(), () => ({ accessToken: tokens.accessToken, accountId: target.accountId, guard }));
  }
}
