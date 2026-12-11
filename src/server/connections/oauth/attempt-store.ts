import {
  StorageSession,
  type StorageMode,
  type StorageResult,
  type StorageTransaction,
  type StorageValue,
} from "../../../shared/storage/session.js";
import type { SecretEnvelope } from "../credentials/ports.js";
import { OAuthError } from "../../security/oauth/errors.js";
import {
  assertOAuthAccountBinding,
  assertOAuthAttemptCapacity,
  assertOAuthAttemptPhase,
  oauthAttemptWithSecret,
  oauthStateHash,
  readOAuthAttempt,
  reserveOAuthAttempt,
  type OAuthAccountBinding,
  type OAuthAttempt,
  type OAuthAttemptTarget,
  type StoredAttempt,
} from "./attempt-policy.js";

type Binding = string | number | null;
type Checked<M extends StorageMode, T> = M extends "sync" ? T : StorageValue<T>;
type Validate<M extends StorageMode> = (attempt: OAuthAttempt) => Checked<M, void>;
type Accept<M extends StorageMode> = (attempt: OAuthAttempt) => Checked<M, OAuthAccountBinding>;

interface OAuthAttemptSQL<M extends StorageMode> extends StorageTransaction<M> {
  table: "publication_oauth_attempts" | "panda_force_publication_oauth_attempts";
  read: StorageTransaction<M>;
  one<T>(statement: string, values?: Binding[]): StorageResult<M, T | null>;
  write(statement: string, values: Binding[]): StorageResult<M, unknown>;
}

/** Consents keep their existing transaction and consume state before contacting the OAuth provider. */
export class OAuthAttemptStore<M extends StorageMode> {
  private session: StorageSession<M>;
  private reads: StorageSession<M>;
  private table: OAuthAttemptSQL<M>["table"];

  constructor(
    private mode: M,
    private sql: OAuthAttemptSQL<M>,
    private now: () => number,
  ) {
    this.session = new StorageSession(mode, sql, "OAuth");
    this.reads = new StorageSession(mode, sql.read, "OAuth read");
    this.table = sql.table;
  }

  private read<T>(work: () => StorageValue<T>): StorageResult<M, T> {
    return this.reads.transaction(work);
  }

  encryptedCount() {
    return this.read(() =>
      this.session.step(
        this.sql.one<{ total: number }>(`SELECT count(*) AS total FROM ${this.table} WHERE secret IS NOT NULL`),
        (row) => row!.total,
      ),
    );
  }

  reserve(target: OAuthAttemptTarget) {
    // SQLite validates and timestamps before taking its immediate lock. MySQL does so after reserving the session.
    const reserved = this.mode === "sync" ? reserveOAuthAttempt(target, () => this.now()) : undefined;
    return this.session.transaction(() =>
      this.recordReservation(reserved ?? reserveOAuthAttempt(target, () => this.now())),
    );
  }

  private recordReservation(attempt: OAuthAttempt) {
    const { ownerId } = attempt;
    return this.session.step(this.sql.write(`DELETE FROM ${this.table} WHERE expiresAt<=?`, [this.now()]), () =>
      this.session.step(this.sql.one<{ count: number }>(`SELECT count(*) AS count FROM ${this.table}`), (total) =>
        this.session.step(
          this.sql.one<{ count: number }>(`SELECT count(*) AS count FROM ${this.table} WHERE ownerId=?`, [ownerId]),
          (owner) => {
            assertOAuthAttemptCapacity(total!.count, owner!.count);
            return this.insertReservation(attempt);
          },
        ),
      ),
    );
  }

  private insertReservation(attempt: OAuthAttempt) {
    // Committing the intent before encryption prevents a slower earlier request from replacing it.
    return this.session.step(
      this.sql.write(
        `UPDATE ${this.table} SET phase='failed',secret=NULL WHERE ownerId=? AND connectionId=? AND phase IN ('preparing','prepared','exchanging','verifying')`,
        [attempt.ownerId, attempt.connectionId],
      ),
      () =>
        this.session.step(
          this.sql.write(
            `INSERT INTO ${this.table}(id,stateHash,ownerId,connectionId,record,phase,secret,expiresAt) VALUES(?,?,?,?,?,?,?,?)`,
            [
              attempt.id,
              null,
              attempt.ownerId,
              attempt.connectionId,
              JSON.stringify(attempt),
              "preparing",
              null,
              attempt.expiresAt,
            ],
          ),
          () => attempt,
        ),
    );
  }

  private owned(owner: string, id: string) {
    return this.session.step(
      this.sql.one<StoredAttempt>(`SELECT record,phase,secret,expiresAt FROM ${this.table} WHERE id=? AND ownerId=?`, [
        id,
        owner,
      ]),
      (row) => {
        const stored = readOAuthAttempt(row, () => this.now());
        if (stored.attempt.id !== id || stored.attempt.ownerId !== owner) throw new OAuthError("authorizationExpired");
        return stored;
      },
    );
  }

  status(owner: string, id: string) {
    return this.read(() => this.session.step(this.owned(owner, id), ({ attempt }) => attempt));
  }

  lookup(owner: string, state: string) {
    return this.read(() =>
      this.session.step<{ id: string } | null, OAuthAttempt>(
        this.sql.one<{ id: string }>(`SELECT id FROM ${this.table} WHERE stateHash=? AND ownerId=?`, [
          oauthStateHash(state),
          owner,
        ]),
        (row) => {
          if (!row) throw new OAuthError("authorizationExpired");
          return this.status(owner, row.id);
        },
      ),
    );
  }

  private updateValidated(
    owner: string,
    id: string,
    expected: "preparing" | "exchanging",
    validate: Validate<M>,
    write: () => StorageResult<M, unknown>,
  ) {
    return this.session.step(this.owned(owner, id), ({ attempt }) => {
      assertOAuthAttemptPhase(attempt, expected);
      return this.session.step(validate(attempt), () =>
        this.session.step<unknown, OAuthAttempt>(write(), () => this.status(owner, id)),
      );
    });
  }

  prepare(owner: string, id: string, state: string, verifier: SecretEnvelope, validate: Validate<M>) {
    const hash = this.mode === "sync" ? oauthStateHash(state) : undefined;
    return this.session.transaction(() => {
      const stateHash = hash ?? oauthStateHash(state);
      return this.updateValidated(owner, id, "preparing", validate, () =>
        this.sql.write(`UPDATE ${this.table} SET phase='prepared',stateHash=?,secret=? WHERE id=?`, [
          stateHash,
          JSON.stringify(verifier),
          id,
        ]),
      );
    });
  }

  claim(owner: string, state: string, validate: Validate<M>) {
    return this.session.transaction(() =>
      this.session.step<OAuthAttempt, { attempt: OAuthAttempt; secret: SecretEnvelope }>(
        this.lookup(owner, state),
        ({ id }) =>
          this.session.step(this.owned(owner, id), (stored) => {
            const { attempt, secret } = oauthAttemptWithSecret(stored, "prepared");
            return this.session.step(validate(attempt), () =>
              this.session.step(
                this.sql.write(`UPDATE ${this.table} SET phase='exchanging',secret=NULL WHERE id=?`, [attempt.id]),
                () => ({ attempt: { ...attempt, phase: "exchanging" as const }, secret }),
              ),
            );
          }),
      ),
    );
  }

  stage(owner: string, id: string, tokens: SecretEnvelope, validate: Validate<M>) {
    return this.session.transaction(() =>
      this.updateValidated(owner, id, "exchanging", validate, () =>
        this.sql.write(`UPDATE ${this.table} SET phase='verifying',secret=? WHERE id=?`, [JSON.stringify(tokens), id]),
      ),
    );
  }

  pending(owner: string, id: string) {
    return this.read(() =>
      this.session.step(this.owned(owner, id), (stored) => oauthAttemptWithSecret(stored, "verifying")),
    );
  }

  complete(owner: string, id: string, accept: Accept<M>) {
    return this.session.transaction(() =>
      this.session.step<{ attempt: OAuthAttempt; secret: SecretEnvelope }, OAuthAccountBinding>(
        this.pending(owner, id),
        ({ attempt }) =>
          this.session.step<OAuthAccountBinding, OAuthAccountBinding>(accept(attempt), (value) => {
            assertOAuthAccountBinding(value, attempt);
            return this.session.step(
              this.sql.write(`UPDATE ${this.table} SET phase='complete',secret=NULL WHERE id=?`, [id]),
              () => value,
            );
          }),
      ),
    );
  }

  abandon(owner: string, id: string) {
    return this.session.transaction(() =>
      this.session.step(this.owned(owner, id), ({ attempt }) => {
        if (attempt.phase === "complete") throw new OAuthError("authorizationConsumed");
        return this.session.step(
          this.sql.write(`UPDATE ${this.table} SET phase='failed',secret=NULL WHERE id=?`, [id]),
          () => undefined,
        );
      }),
    );
  }
}
