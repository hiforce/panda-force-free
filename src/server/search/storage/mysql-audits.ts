import type { StorageTransaction } from "../../../shared/storage/session.js";
import type { MySQLMetadataContext } from "../../knowledge/storage/mysql-context.js";
import { SearchAuditLedger } from "./audit-ledger.js";

export class MySQLSearchAudits extends SearchAuditLedger<"async"> {
  constructor(db: MySQLMetadataContext, now = Date.now) {
    const transaction: StorageTransaction<"async"> = { transaction: (work) => db.atomic(async () => work()) };
    super(
      "async",
      {
        one: (sql, ...values) => db.one(sql, values),
        run: (sql, ...values) => db.execute(sql, values),
      },
      { read: transaction, write: transaction },
      now,
    );
  }
}
