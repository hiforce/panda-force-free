import type { MySQLMetadataContext } from "../../knowledge/storage/mysql-context.js";
import { StorageSession } from "../../../shared/storage/session.js";
import { createResourceScanRecovery, type ResourceScanRecoveryRecords } from "./resource-scan-recovery-workflow.js";
import type { ResourceScanRow } from "./resource-scan-values.js";
import { mysqlResourceScanConnection, mysqlSelectResourceScanConnection } from "./mysql-resource-scan-selection.js";

export function mysqlResourceScanRecovery(db: MySQLMetadataContext, now: () => number) {
  const session = new StorageSession(
    "async",
    { transaction: (work) => db.atomic(async () => work()) },
    "scan recovery",
  );
  const records: ResourceScanRecoveryRecords = {
    row: (storage) =>
      db.one<ResourceScanRow>("SELECT * FROM panda_force_search_resource_scans WHERE storage=?", [storage]),
    async removed(storage, start, end) {
      const row = await db.one<{ n: number }>(
        "SELECT count(*) n FROM panda_force_search_resources WHERE storage=? AND state='deleted' AND updatedAt>=? AND updatedAt<=?",
        [storage, start, end],
      );
      return row!.n;
    },
    async epochUsed(storage, epoch) {
      return !!(await db.one(
        "SELECT 1 FROM panda_force_search_resource_observations WHERE storage=? AND epoch=? UNION ALL SELECT 1 FROM panda_force_search_resource_requests WHERE storage=? AND epoch=? LIMIT 1",
        [storage, epoch, storage, epoch],
      ));
    },
    async reset({ storage, epoch, now, cursor, previous, summary }) {
      await db.execute(
        "UPDATE panda_force_search_resource_scans SET epoch=?,state='queued',token=NULL,leaseUntil=0,nextAt=?,`cursor`=?,batches=0,startedAt=NULL,checkedAt=NULL,completedAt=NULL,attempts=0,failure=NULL,previous=?,summary=? WHERE storage=?",
        [epoch, now, cursor, previous, summary, storage],
      );
    },
    async remember(storage, marker) {
      await db.execute(
        "INSERT INTO panda_force_search_meta(id,value) VALUES(?,?) ON DUPLICATE KEY UPDATE value=VALUES(value)",
        ["resource-scan-recovery:" + storage, marker],
      );
    },
    async carrySelection(storage, oldEpoch, epoch) {
      try {
        const connection = await mysqlResourceScanConnection(db, storage, oldEpoch);
        if (connection) await mysqlSelectResourceScanConnection(db, storage, epoch, connection);
      } catch {
        // Explicit selection failures stay visible until the owner retries.
      }
    },
  };
  return createResourceScanRecovery(session, records, now);
}
