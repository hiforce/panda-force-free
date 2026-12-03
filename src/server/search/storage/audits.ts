import type { Database } from "bun:sqlite";
import type { SearchAuditStore } from "../audit/contracts.js";
import { SearchAuditLedger } from "./audit-ledger.js";

export class SearchAudits extends SearchAuditLedger<"sync"> implements SearchAuditStore {
  constructor(db: Database, now = Date.now) {
    super(
      "sync",
      {
        one: <T>(sql: string, ...values: (string | number | null)[]) =>
          db.query<T, (string | number | null)[]>(sql).get(...values),
        run: (sql, ...values) => db.query(sql).run(...values),
      },
      {
        read: { transaction: (work) => work() },
        write: { transaction: (work) => db.transaction(() => work()).immediate() },
      },
      now,
    );
  }
}
