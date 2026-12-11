import { randomUUID } from "node:crypto";
import type { SocialAccount } from "../../../shared/connections/accounts.js";
import {
  StorageSession,
  type StorageMode,
  type StorageResult,
  type StorageTransaction,
  type StorageValue,
} from "../../../shared/storage/session.js";
import type { CredentialEncryption, CredentialStore } from "../credentials/ports.js";
import type { OAuthConnectionOwner } from "../oauth/owner-port.js";
import type { OAuthAttemptTarget } from "../oauth/attempt-policy.js";
import { OAuthError } from "../../security/oauth/errors.js";
import { ConnectionError } from "../errors.js";
import { connectionId, connectionVersion } from "../validation.js";
import { accountInput, accountUpdate } from "./input.js";
import { accountAuthorizationView } from "./authorization-view.js";
import type { AccountTokenOwner, AccountTokenTarget } from "./token-port.js";
import type { AccountApplication, AccountProviderFactory, SocialAccountRecords, StoredSocialAccount } from "./ports.js";
import {
  acceptSocialAccount,
  assertAccountAcceptance,
  assertAuthorizationTarget,
  authorizationTarget,
  configurationBinding,
  newSocialAccount,
  savedOAuthApplication,
  tokenBinding,
  tokenTarget,
  updateSocialAccount,
} from "./account-state.js";

type AccountReadsAndCreate<M extends StorageMode> = {
  [K in "get" | "list" | "create"]: (
    ...args: Parameters<SocialAccountRecords[K]>
  ) => StorageResult<M, ReturnType<SocialAccountRecords[K]>>;
};
type AccountRecords<M extends StorageMode> = AccountReadsAndCreate<M> & {
  change(
    owner: string,
    id: string,
    version: number,
    mutate: (current: StoredSocialAccount) => StorageResult<M, StoredSocialAccount>,
  ): StorageResult<M, SocialAccount>;
  rotate(
    target: AccountTokenTarget,
    grant: Parameters<SocialAccountRecords["rotate"]>[1],
    persist: () => StorageResult<M, { revision: number }>,
  ): StorageResult<M, void>;
};
type AccountSecrets<M extends StorageMode> = {
  [K in "get" | "put"]: (...args: Parameters<CredentialStore[K]>) => StorageResult<M, ReturnType<CredentialStore[K]>>;
};
type ProjectCheck<M extends StorageMode> = (
  owner: string,
  project: string,
) => M extends "sync" ? undefined : StorageValue<void>;

/** Account policy shared by the two native commit implementations. OAuth acceptance stays synchronous in SQLite. */
export class SocialAccountService<M extends StorageMode> {
  private readonly session: StorageSession<M>;

  constructor(
    mode: M,
    transactions: StorageTransaction<M>,
    private readonly store: AccountRecords<M>,
    private readonly secrets: AccountSecrets<M>,
    private readonly cipher: CredentialEncryption,
    private readonly providers: Record<SocialAccount["provider"], AccountProviderFactory>,
    private readonly requireProject: ProjectCheck<NoInfer<M>>,
  ) {
    this.session = new StorageSession(mode, transactions, "social account");
  }

  private owned(owner: string, id: string): StorageResult<M, StoredSocialAccount> {
    return this.session.run(() =>
      this.session.step(this.store.get(owner, connectionId(id)), (value) =>
        this.session.step(this.requireProject(owner, value.connection.projectId), () => value),
      ),
    );
  }

  detail(owner: string, id: string): StorageResult<M, SocialAccount> {
    return this.session.run(() =>
      this.session.step(this.owned(owner, id), ({ connection }) =>
        accountAuthorizationView(owner, connection, this.secrets),
      ),
    );
  }

  list(owner: string, project: string): StorageResult<M, SocialAccount[]> {
    return this.session.run(() =>
      this.session.step(this.requireProject(owner, connectionId(project)), () =>
        this.session.step(this.store.list(owner, project), (accounts) =>
          this.session.map(accounts, (account) => accountAuthorizationView(owner, account, this.secrets)),
        ),
      ),
    );
  }

  private async sealApplication(owner: string, provider: SocialAccount["provider"], application: AccountApplication) {
    const { configuration } = this.providers[provider](application);
    const configurationId = randomUUID();
    const secret = await this.cipher.seal(configurationBinding(owner, configurationId), { ...application });
    return { configuration, configurationId, secret };
  }

  async create(owner: string, value: unknown) {
    const input = accountInput(value);
    const configuration = await this.session.step(this.requireProject(owner, input.projectId), () =>
      this.sealApplication(owner, input.provider, input.application),
    );
    const authorize = () => this.requireProject(owner, input.projectId);
    const created = await this.session.step(authorize(), () => {
      const now = Date.now();
      return this.session.transaction(() =>
        this.underLock(authorize, () => this.store.create(newSocialAccount(owner, input, configuration, now))),
      );
    });
    return accountAuthorizationView(owner, created, this.secrets);
  }

  async update(owner: string, id: string, value: unknown) {
    const previous = await this.owned(owner, id),
      input = accountUpdate(value);
    if (input.version !== previous.connection.version) throw new ConnectionError("conflict", 409);
    const configuration = input.application
      ? await this.sealApplication(owner, previous.connection.provider, input.application)
      : { configuration: previous.configuration, configurationId: previous.configurationId, secret: previous.secret };
    const invalidate = configuration.configuration !== previous.configuration || !input.enabled;
    // Preserve monotonically increasing revisions when removing tokens so stale reads cannot see an ABA revision.
    const erased =
      invalidate && previous.credentialRevision
        ? await this.cipher.seal(tokenBinding(owner, previous.connection), { kind: "disconnected" })
        : null;
    const updated = await this.session.step(this.owned(owner, id), () =>
      this.store.change(owner, id, input.version, (current) =>
        this.underLock(
          () => this.owned(owner, id),
          () => {
            const credentialRevision = erased
              ? this.session.step(
                  this.secrets.put(tokenBinding(owner, current.connection), current.credentialRevision, erased),
                  ({ revision }) => revision,
                )
              : current.credentialRevision;
            return this.session.step(credentialRevision, (revision) =>
              updateSocialAccount(current, input, configuration, revision, invalidate),
            );
          },
        ),
      ),
    );
    return accountAuthorizationView(owner, updated, this.secrets);
  }

  /** Revoke local usage and erase saved tokens while retaining the immutable account association. */
  disconnect(owner: string, id: string, version: number) {
    return this.session.step(this.detail(owner, id), (current) =>
      this.update(owner, id, { version: connectionVersion(version), name: current.name, enabled: false }),
    ) as Promise<SocialAccount>;
  }

  current(owner: string, id: string): StorageResult<M, OAuthAttemptTarget> {
    return this.session.run(() =>
      this.session.step(this.owned(owner, id), (value) => authorizationTarget(owner, id, value)),
    );
  }

  private checkTarget(target: OAuthAttemptTarget) {
    return this.session.step(this.current(target.ownerId, target.connectionId), (current) =>
      assertAuthorizationTarget(current, target),
    );
  }

  async provider(target: OAuthAttemptTarget) {
    const { value, saved } = await this.session.step(this.owned(target.ownerId, target.connectionId), (value) =>
      this.session.step(this.checkTarget(target), async () => {
        const saved = await this.cipher.open(configurationBinding(target.ownerId, value.configurationId), value.secret);
        return { value, saved };
      }),
    );
    const application = savedOAuthApplication(value, target, saved);
    const provider = this.providers[value.connection.provider](application);
    await this.checkTarget(target);
    if (provider.configuration !== target.configuration) throw new OAuthError("authorizationRejected");
    return provider;
  }

  accessTarget(owner: string, id: string): StorageResult<M, AccountTokenTarget> {
    return this.session.run(() =>
      this.session.step(this.current(owner, id), (target) =>
        this.session.step(this.owned(owner, id), (value) => tokenTarget(target, value)),
      ),
    );
  }

  rotate(...[target, lease, secret, grant]: Parameters<AccountTokenOwner["rotate"]>): StorageResult<M, void> {
    const authorize = () => this.accessTarget(target.ownerId, target.connectionId);
    return this.session.run(() =>
      this.session.step(authorize(), () =>
        this.store.rotate(target, grant, () =>
          this.underLock(authorize, () =>
            this.secrets.put(
              { ownerId: target.ownerId, connectionId: target.connectionId, connectorId: target.providerId },
              target.credentialRevision,
              secret,
              lease,
            ),
          ),
        ),
      ),
    );
  }

  accept(input: Parameters<OAuthConnectionOwner["accept"]>[0]): StorageResult<M, SocialAccount> {
    const { attempt, account, grant, credential } = input;
    const authorize = () => this.current(attempt.ownerId, attempt.connectionId);
    return this.session.run(() =>
      this.session.step(authorize(), () =>
        this.store.change(attempt.ownerId, attempt.connectionId, attempt.connectionVersion, (current) =>
          this.underLock(authorize, () => {
            assertAccountAcceptance(current, attempt, account);
            return this.session.step(
              this.secrets.put(
                tokenBinding(attempt.ownerId, current.connection),
                current.credentialRevision,
                credential,
              ),
              (metadata) => acceptSocialAccount(current, account, grant, metadata.revision),
            );
          }),
        ),
      ),
    );
  }

  private underLock<T>(authorize: () => StorageValue<unknown>, work: () => StorageValue<T>): StorageResult<M, T> {
    return this.session.run(() => this.session.step(authorize(), work));
  }
}
