import type { MySQLSession } from "../../database/mysql-session.js";
import type { OAuthAttemptRecords } from "./ports.js";
import type { AsyncPublicationStore } from "../async-ports.js";
import { OAuthAttemptStore } from "./attempt-store.js";

export {
  oauthStateHash,
  type OAuthAttempt,
  type OAuthAttemptPhase,
  type OAuthAttemptTarget,
} from "./attempt-policy.js";

export class MySQLOAuthAttempts
  extends OAuthAttemptStore<"async">
  implements AsyncPublicationStore<OAuthAttemptRecords>
{
  constructor(db: MySQLSession, now = Date.now) {
    super(
      "async",
      {
        table: "panda_force_publication_oauth_attempts",
        transaction: (work) => db.write(work),
        read: { transaction: (work) => db.read(work) },
        one: (statement, values) => db.one(statement, values),
        write: (statement, values) => db.execute(statement, values),
      },
      now,
    );
  }
}
