import type { Database } from "bun:sqlite";
import type { SourceStageStore } from "./ports.js";
import type { SourceStageCapacity } from "./records.js";
import type { SourceStageConnection, SourceStageSqlValue } from "./ledger-records.js";
import { SourceStageLedger } from "./ledger.js";

function sqliteStageConnection(db: Database): SourceStageConnection<"sync"> {
  return {
    read: { transaction: (work) => work() },
    write: { transaction: (work) => db.transaction(work).immediate() },
    get: <T>(sql: string, ...args: SourceStageSqlValue[]) => db.query<T, SourceStageSqlValue[]>(sql).get(...args),
    all: <T>(sql: string, ...args: SourceStageSqlValue[]) => db.query<T, SourceStageSqlValue[]>(sql).all(...args),
    run: (sql, ...args) => db.query(sql).run(...args),
  };
}

/** SQLite holds its immediate metadata transaction through the record and event writes. */
export class SqliteSourceStages extends SourceStageLedger<"sync"> implements SourceStageStore {
  constructor(db: Database, capacity?: SourceStageCapacity) {
    super("sync", sqliteStageConnection(db), "package", capacity);
  }
}
