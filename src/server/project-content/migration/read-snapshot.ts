import type { Database } from "bun:sqlite";
import { sqliteReadQueries, type ReadQueries, type ReadStatement } from "../../database/read-queries.js";
import { ProjectContentError } from "../errors.js";

/** SQLite is also opened read-only. This facade prevents constructor writes and guards escaped statement lifetimes. */
export function migrationReadQueries(db: Database, assertOpen: () => void): ReadQueries {
  const reads = sqliteReadQueries(db);
  return Object.freeze({
    query<Row, Parameters extends (string | number | null)[]>(sql: string) {
      assertOpen();
      if (!/^\s*SELECT\b/i.test(sql)) throw new ProjectContentError("invalidFile");
      const statement = reads.query<Row, Parameters>(sql);
      const guarded: ReadStatement<Row, Parameters> = {
        get(...values) {
          assertOpen();
          return statement.get(...values);
        },
        all(...values) {
          assertOpen();
          return statement.all(...values);
        },
        *iterate(...values) {
          assertOpen();
          for (const row of statement.iterate(...values)) {
            assertOpen();
            yield row;
          }
        },
      };
      return Object.freeze(guarded);
    },
  });
}
