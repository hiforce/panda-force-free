import type { MySQLMetadataContext } from "../../knowledge/storage/mysql-context.js";
import type { StorageTransaction } from "../../../shared/storage/session.js";
import { mysqlResourceScanBatch } from "./mysql-resource-scan-batch.js";
import { mysqlResourceScanRecovery } from "./mysql-resource-scan-recovery.js";
import { mysqlResourceScanConnection, mysqlSelectResourceScanConnection } from "./mysql-resource-scan-selection.js";
import { ResourceScanSchedule, activeResourceScanLease, resourceScanLeaseMs } from "./resource-scan-schedule.js";

export class MySQLSearchResourceScans extends ResourceScanSchedule<"async"> {
  constructor(db: MySQLMetadataContext, now = Date.now) {
    const recovery = mysqlResourceScanRecovery(db, now);
    const transaction: StorageTransaction<"async"> = { transaction: (work) => db.atomic(async () => work()) };
    super(
      "async",
      "mysql",
      {
        get: (statement, ...values) => db.one(statement, values),
        run: (statement, ...values) => db.execute(statement, values),
        recovery,
        connection: (storage, epoch) => mysqlResourceScanConnection(db, storage, epoch),
        selectConnection: (storage, epoch, connection) =>
          mysqlSelectResourceScanConnection(db, storage, epoch, connection),
        async renew({ storage, epoch, token }) {
          const row = await db.one(`SELECT 1 FROM panda_force_search_resource_scans WHERE ${activeResourceScanLease}`, [
            storage,
            epoch,
            token,
            now(),
          ]);
          if (!row) return false;
          // A valid renewal can leave the deadline unchanged when the clock has not advanced.
          await db.execute("UPDATE panda_force_search_resource_scans SET leaseUntil=? WHERE storage=?", [
            now() + resourceScanLeaseMs,
            storage,
          ]);
          return true;
        },
        finish: mysqlResourceScanBatch(db, recovery, now),
      },
      { read: transaction, write: transaction },
      now,
    );
  }
}
