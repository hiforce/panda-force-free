import type { Database } from "bun:sqlite";
import type { ResourceScanStore } from "../resources/scan-contracts.js";
import { sqliteResourceScanBatch } from "./resource-scan-batch.js";
import { sqliteResourceScanRecovery } from "./resource-scan-recovery.js";
import { ResourceScanSchedule, activeResourceScanLease, resourceScanLeaseMs } from "./resource-scan-schedule.js";
import { resourceScanConnection, selectResourceScanConnection } from "./resource-scan-selection.js";

export class SearchResourceScans extends ResourceScanSchedule<"sync"> implements ResourceScanStore {
  constructor(db: Database, now = Date.now) {
    const recovery = sqliteResourceScanRecovery(db, now);
    const renew = db.query(`UPDATE search_resource_scans SET leaseUntil=? WHERE ${activeResourceScanLease}`);
    super(
      "sync",
      "sqlite",
      {
        get: (statement, ...values) => db.query(statement).get(...values),
        run: (statement, ...values) => db.query(statement).run(...values),
        recovery,
        connection: (storage, epoch) => resourceScanConnection(db, storage, epoch),
        selectConnection: (storage, epoch, connection) => selectResourceScanConnection(db, storage, epoch, connection),
        renew: ({ storage, epoch, token }) =>
          renew.run(now() + resourceScanLeaseMs, storage, epoch, token, now()).changes === 1,
        finish: sqliteResourceScanBatch(db, recovery, now),
      },
      {
        read: { transaction: (work) => work() },
        write: { transaction: (work) => db.transaction(work).immediate() },
      },
      now,
    );
  }
}
