import type { Database } from "bun:sqlite";
import { StorageSession } from "../../../shared/storage/session.js";
import { createResourceScanRecovery, type ResourceScanRecoveryRecords } from "./resource-scan-recovery-workflow.js";
import type { ResourceScanRow } from "./resource-scan-values.js";
import { resourceScanConnection, selectResourceScanConnection } from "./resource-scan-selection.js";

export function sqliteResourceScanRecovery(db: Database, now: () => number) {
  const session = new StorageSession(
    "sync",
    { transaction: (work) => db.transaction(work).immediate() },
    "scan recovery",
  );
  const records: ResourceScanRecoveryRecords = {
    row: (storage) =>
      db.query<ResourceScanRow, [string]>("SELECT * FROM search_resource_scans WHERE storage=?").get(storage),
    removed: (storage, start, end) =>
      db
        .query<{ n: number }, [string, number, number]>(
          "SELECT count(*) n FROM search_resources WHERE storage=? AND state='deleted' AND updatedAt>=? AND updatedAt<=?",
        )
        .get(storage, start, end)!.n,
    epochUsed: (storage, epoch) =>
      !!db
        .query(
          "SELECT 1 FROM search_resource_observations WHERE storage=? AND epoch=? UNION ALL SELECT 1 FROM search_resource_requests WHERE storage=? AND epoch=? LIMIT 1",
        )
        .get(storage, epoch, storage, epoch),
    reset({ storage, epoch, now, cursor, previous, summary }) {
      db.query(
        "UPDATE search_resource_scans SET epoch=?,state='queued',token=NULL,leaseUntil=0,nextAt=?,cursor=?,batches=0,startedAt=NULL,checkedAt=NULL,completedAt=NULL,attempts=0,failure=NULL,previous=?,summary=? WHERE storage=?",
      ).run(epoch, now, cursor, previous, summary, storage);
    },
    remember(storage, marker) {
      db.query("INSERT OR REPLACE INTO search_meta VALUES(?,?)").run("resource-scan-recovery:" + storage, marker);
    },
    carrySelection(storage, oldEpoch, epoch) {
      try {
        const connection = resourceScanConnection(db, storage, oldEpoch);
        if (connection) selectResourceScanConnection(db, storage, epoch, connection);
      } catch {
        // Explicit selection failures stay visible until the owner retries.
      }
    },
  };
  return createResourceScanRecovery(session, records, now);
}
