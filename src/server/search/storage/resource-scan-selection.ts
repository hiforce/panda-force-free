import type { Database } from "bun:sqlite";
import { encodeScanConnection, readScanConnection, resourceScanConnectionKey } from "./resource-scan-values.js";

/** Pin only a configured profile identifier. Credentials remain in their independently encrypted connection store. */
export function selectResourceScanConnection(db: Database, storage: string, epoch: number, connection: string) {
  db.query("INSERT OR REPLACE INTO search_meta VALUES(?,?)").run(
    resourceScanConnectionKey(storage),
    encodeScanConnection(epoch, connection),
  );
}

export function resourceScanConnection(db: Database, storage: string, epoch: number) {
  const row = db
    .query<{ value: string }, [string]>("SELECT value FROM search_meta WHERE id=?")
    .get(resourceScanConnectionKey(storage));
  return row ? readScanConnection(row.value, epoch) : null;
}
