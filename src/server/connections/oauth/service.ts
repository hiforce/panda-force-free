import type { AwaitableStore } from "../../../shared/async-store.js";
import { StorageEvaluation, type StorageMode, type StorageValue } from "../../../shared/storage/session.js";
import type { CredentialEncryption, SecretEnvelope } from "../credentials/ports.js";
import type { OAuthAttempt } from "./attempt-policy.js";
import type { OAuthAttemptStore } from "./attempt-store.js";
import { OAuthError } from "../../security/oauth/errors.js";
import type { OAuthConnectionOwner } from "./owner-port.js";
import { createPkce } from "../../security/oauth/pkce.js";
import { oauthTokenValue } from "./tokens.js";

type ConsentAttempts = Pick<
  OAuthAttemptStore<StorageMode>,
  "reserve" | "prepare" | "claim" | "stage" | "pending" | "status" | "lookup" | "complete"
> & {
  abandon(owner: string, id: string): StorageValue<void>;
};

const binding = (attempt: OAuthAttempt) => ({
  connectionId: attempt.id,
  connectorId: "oauth",
  ownerId: attempt.ownerId,
});
const publicStatus = (attempt: OAuthAttempt) => ({
  id: attempt.id,
  connectionId: attempt.connectionId,
  phase: attempt.phase,
  expiresAt: attempt.expiresAt,
});

type ConsentReceipt = ReturnType<typeof publicStatus>;

/** Consent and identity verification keep remote operations outside the attempt transaction. */
export class OAuthConsent<M extends StorageMode = "sync"> {
  private readonly flow: StorageEvaluation<M>;

  constructor(
    private attempts: ConsentAttempts,
    private cipher: CredentialEncryption,
    private owners: AwaitableStore<OAuthConnectionOwner>,
    mode: M = "sync" as M,
  ) {
    this.flow = new StorageEvaluation(mode, "OAuth consent");
  }

  private current(owner: string, connection: string) {
    return this.flow.step(this.owners.current(owner, connection), (target) => {
      if (target.ownerId !== owner || target.connectionId !== connection) throw new OAuthError("authorizationRejected");
      return target;
    });
  }

  private unchanged(attempt: OAuthAttempt) {
    return this.flow.step(this.current(attempt.ownerId, attempt.connectionId), (target) => {
      if (
        target.projectId !== attempt.projectId ||
        target.connectionVersion !== attempt.connectionVersion ||
        target.providerId !== attempt.providerId ||
        target.configuration !== attempt.configuration
      )
        throw new OAuthError("authorizationRejected");
      return target;
    });
  }

  private validate = (attempt: OAuthAttempt) => this.flow.step(this.unchanged(attempt), () => undefined);

  private async provider(attempt: OAuthAttempt) {
    const provider = await this.flow.step(this.unchanged(attempt), (target) => this.owners.provider(target));
    return this.flow.step(this.unchanged(attempt), () => {
      if (provider.configuration !== attempt.configuration) throw new OAuthError("authorizationRejected");
      return provider;
    });
  }

  async start(owner: string, connection: string) {
    return this.flow.step(this.current(owner, connection), (target) =>
      this.flow.step(this.attempts.reserve(target), (attempt) => this.prepare(owner, attempt)),
    );
  }

  private async prepare(owner: string, attempt: OAuthAttempt) {
    const keys = createPkce();
    try {
      const provider = await this.provider(attempt);
      const url = provider.authorize(keys.state, keys.challenge);
      const secret = await this.cipher.seal(binding(attempt), { kind: "pkce", verifier: keys.verifier });
      const prepared = await this.attempts.prepare(owner, attempt.id, keys.state, secret, this.validate);
      return { ...publicStatus(prepared), url };
    } catch (error) {
      await this.abandon(owner, attempt.id);
      throw error;
    }
  }

  private async abandon(owner: string, id: string) {
    try {
      await this.attempts.abandon(owner, id);
    } catch (error) {
      if (!(error instanceof OAuthError && error.code === "authorizationExpired")) throw error;
    }
  }

  stateStatus(owner: string, state: string) {
    return this.flow.run(() => this.flow.step(this.attempts.lookup(owner, state), publicStatus));
  }

  status(owner: string, id: string) {
    return this.flow.run(() => this.flow.step(this.attempts.status(owner, id), publicStatus));
  }

  async callback(owner: string, state: string, code: string): Promise<ConsentReceipt> {
    return this.flow.step(this.attempts.lookup(owner, state), (previous) => {
      if (previous.phase === "verifying") return this.verify(owner, previous.id);
      if (previous.phase !== "prepared") return publicStatus(previous);
      // A failed claim cannot abandon another caller's in-flight exchange.
      return this.flow.step(this.attempts.claim(owner, state, this.validate), ({ attempt, secret }) =>
        this.exchange(owner, previous.id, attempt, secret, code),
      );
    });
  }

  private async exchange(owner: string, id: string, attempt: OAuthAttempt, secret: SecretEnvelope, code: string) {
    try {
      const provider = await this.provider(attempt);
      const value = await this.cipher.open(binding(attempt), secret);
      if (value.kind !== "pkce" || typeof value.verifier !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(value.verifier))
        throw new OAuthError("invalidOAuthInput");
      const verifier = value.verifier;
      const tokens = oauthTokenValue(
        await this.flow.step(this.unchanged(attempt), () => provider.exchange(code, verifier)),
      );
      const encrypted = await this.cipher.seal(binding(attempt), { kind: "tokens", tokens });
      await this.attempts.stage(owner, id, encrypted, this.validate);
    } catch (error) {
      // Expiry may already have removed the record. Never replay a consumed authorization code.
      await this.abandon(owner, id);
      throw error;
    }
    return this.verify(owner, id);
  }

  async verify(owner: string, id: string): Promise<ConsentReceipt> {
    return this.flow.step(this.attempts.status(owner, id), (status) =>
      status.phase === "complete"
        ? publicStatus(status)
        : this.flow.step(this.attempts.pending(owner, id), ({ attempt, secret }) =>
            this.verifyPending(owner, id, attempt, secret),
          ),
    );
  }

  private async verifyPending(
    ownerId: string,
    id: string,
    attempt: OAuthAttempt,
    secret: SecretEnvelope,
  ): Promise<ConsentReceipt> {
    const provider = await this.provider(attempt);
    const saved = await this.cipher.open(binding(attempt), secret);
    if (saved.kind !== "tokens") throw new OAuthError("invalidOAuthResponse");
    const tokens = oauthTokenValue(saved.tokens);
    const account = await this.flow.step(this.unchanged(attempt), () => provider.identity(tokens));
    const credential = await this.cipher.seal(
      { ownerId, connectionId: attempt.connectionId, connectorId: attempt.providerId },
      { ...tokens, accountId: account.id },
    );
    // Concurrent callbacks may have completed the same read-only verification.
    try {
      return await this.flow.step(this.attempts.status(ownerId, id), (current) => {
        if (current.phase === "complete") return publicStatus(current);
        const accepted = this.attempts.complete(ownerId, id, (value) =>
          this.flow.step(this.unchanged(value), () =>
            this.owners.accept({
              attempt: value,
              account,
              grant: { expiresAt: tokens.expiresAt, scopes: tokens.scopes },
              credential,
            }),
          ),
        );
        return this.flow.step(accepted, () => this.status(ownerId, id));
      });
    } catch (error) {
      if (!(error instanceof OAuthError && error.code === "authorizationConsumed")) throw error;
      const current = await this.status(ownerId, id);
      if (current.phase !== "complete") throw error;
      return current;
    }
  }

  decline(owner: string, state: string) {
    return this.flow.run<ConsentReceipt>(() =>
      this.flow.step(this.attempts.lookup(owner, state), (attempt) => {
        if (attempt.phase === "complete" || attempt.phase === "failed") return publicStatus(attempt);
        return this.flow.step(this.attempts.abandon(owner, attempt.id), () => this.status(owner, attempt.id));
      }),
    );
  }
}
