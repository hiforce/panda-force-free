import type { Database } from "bun:sqlite";
import { OAuthError } from "../../security/oauth/errors.js";
import type { OAuthAttemptRecords } from "./ports.js";
import { OAuthAttemptStore } from "./attempt-store.js";

export {
  oauthStateHash,
  type OAuthAttempt,
  type OAuthAttemptPhase,
  type OAuthAttemptTarget,
} from "./attempt-policy.js";

export class OAuthAttempts extends OAuthAttemptStore<"sync"> implements OAuthAttemptRecords {
  constructor(db: Database, now = Date.now) {
    super(
      "sync",
      {
        table: "publication_oauth_attempts",
        transaction: (work) => db.transaction(work).immediate(),
        read: { transaction: (work) => work() },
        one: <T>(statement: string, values: (string | number | null)[] = []) =>
          db.query<T, typeof values>(statement).get(...values),
        write: (statement, values) => db.query(statement).run(...values),
      },
      now,
    );
    db.exec(
      "CREATE TABLE IF NOT EXISTS publication_oauth_schema(id INTEGER PRIMARY KEY CHECK(id=1),version INTEGER NOT NULL)",
    );
    db.transaction(() => {
      const version =
        db.query<{ version: number }, []>("SELECT version FROM publication_oauth_schema WHERE id=1").get()?.version ||
        0;
      if (version > 1) throw new OAuthError("authorizationUnavailable");
      if (!version)
        db.exec(`CREATE TABLE publication_oauth_attempts (
        id TEXT PRIMARY KEY,stateHash TEXT UNIQUE,ownerId TEXT NOT NULL,connectionId TEXT NOT NULL,record TEXT NOT NULL,
        phase TEXT NOT NULL,secret TEXT,expiresAt INTEGER NOT NULL
      ); CREATE INDEX publication_oauth_owner ON publication_oauth_attempts(ownerId);
      INSERT INTO publication_oauth_schema VALUES(1,1);`);
    }).immediate();
  }
}
