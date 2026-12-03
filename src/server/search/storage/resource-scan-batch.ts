import type { Database } from "bun:sqlite";
import { StorageSession } from "../../../shared/storage/session.js";
import {
  createResourceScanBatch,
  type ResourceScanBatchRecords,
  type StoredScanObservation,
} from "./resource-scan-batch-workflow.js";

export function sqliteResourceScanBatch(
  db: Database,
  { read, reset }: Pick<ResourceScanBatchRecords, "read" | "reset">,
  now: () => number,
) {
  const session = new StorageSession("sync", { transaction: (work) => db.transaction(work).immediate() }, "scan batch");
  return createResourceScanBatch(
    session,
    {
      read,
      reset,
      observation: (storage, epoch, name) =>
        db
          .query<StoredScanObservation, [string, number, string]>(
            "SELECT name,status,missing FROM search_resource_observations WHERE storage=? AND epoch=? AND name=?",
          )
          .get(storage, epoch, name),
      record(storage, epoch, observation, at) {
        db.query(
          `INSERT INTO search_resource_observations VALUES(?,?,?,?,?,?) ON CONFLICT(storage,epoch,name) DO UPDATE SET status=CASE WHEN status='removed' THEN status ELSE excluded.status END,missing=CASE WHEN status='removed' THEN 0 ELSE excluded.missing END,checkedAt=excluded.checkedAt`,
        ).run(storage, epoch, observation.name, observation.status, observation.missing ? 1 : 0, at);
      },
      checkpoint(storage, row) {
        db.query(
          "UPDATE search_resource_scans SET state=?,token=NULL,leaseUntil=0,nextAt=?,cursor=?,batches=batches+1,checkedAt=?,completedAt=?,attempts=?,failure=?,summary=? WHERE storage=?",
        ).run(
          row.state,
          row.nextAt,
          row.cursor,
          row.checkedAt,
          row.completedAt,
          row.attempts,
          row.failure,
          row.summary,
          storage,
        );
      },
      prune(storage, olderThan) {
        db.query(
          "DELETE FROM search_resource_observations WHERE rowid IN (SELECT rowid FROM search_resource_observations WHERE storage=? AND epoch<? LIMIT 256)",
        ).run(storage, olderThan);
      },
    },
    now,
  );
}
