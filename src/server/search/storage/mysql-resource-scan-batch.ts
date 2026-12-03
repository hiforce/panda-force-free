import type { MySQLMetadataContext } from "../../knowledge/storage/mysql-context.js";
import { StorageSession } from "../../../shared/storage/session.js";
import {
  createResourceScanBatch,
  type ResourceScanBatchRecords,
  type StoredScanObservation,
} from "./resource-scan-batch-workflow.js";

export function mysqlResourceScanBatch(
  db: MySQLMetadataContext,
  { read, reset }: Pick<ResourceScanBatchRecords, "read" | "reset">,
  now: () => number,
) {
  const session = new StorageSession("async", { transaction: (work) => db.atomic(async () => work()) }, "scan batch");
  return createResourceScanBatch(
    session,
    {
      read,
      reset,
      observation: (storage, epoch, name) =>
        db.one<StoredScanObservation>(
          "SELECT name,status,missing FROM panda_force_search_resource_observations WHERE storage=? AND epoch=? AND name=?",
          [storage, epoch, name],
        ),
      async record(storage, epoch, observation, at) {
        await db.execute(
          `INSERT INTO panda_force_search_resource_observations VALUES(?,?,?,?,?,?) ON DUPLICATE KEY UPDATE missing=CASE WHEN status='removed' THEN 0 ELSE VALUES(missing) END,status=CASE WHEN status='removed' THEN status ELSE VALUES(status) END,checkedAt=VALUES(checkedAt)`,
          [storage, epoch, observation.name, observation.status, observation.missing ? 1 : 0, at],
        );
      },
      async checkpoint(storage, row) {
        await db.execute(
          "UPDATE panda_force_search_resource_scans SET state=?,token=NULL,leaseUntil=0,nextAt=?,`cursor`=?,batches=batches+1,checkedAt=?,completedAt=?,attempts=?,failure=?,summary=? WHERE storage=?",
          [
            row.state,
            row.nextAt,
            row.cursor,
            row.checkedAt,
            row.completedAt,
            row.attempts,
            row.failure,
            row.summary,
            storage,
          ],
        );
      },
      async prune(storage, olderThan) {
        await db.execute(
          "DELETE FROM panda_force_search_resource_observations WHERE storage=? AND epoch<? ORDER BY epoch,name LIMIT 256",
          [storage, olderThan],
        );
      },
    },
    now,
  );
}
