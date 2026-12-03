import type { MySQLMetadataContext } from "../../knowledge/storage/mysql-context.js";

import { encodeScanConnection, readScanConnection, resourceScanConnectionKey } from "./resource-scan-values.js";

/** Pin only a configured profile identifier. Credentials remain in their independently encrypted connection store. */
export async function mysqlSelectResourceScanConnection(
  db: MySQLMetadataContext,
  storage: string,
  epoch: number,
  connection: string,
) {
  await db.execute(
    "INSERT INTO panda_force_search_meta(id,value) VALUES(?,?) ON DUPLICATE KEY UPDATE value=VALUES(value)",
    [resourceScanConnectionKey(storage), encodeScanConnection(epoch, connection)],
  );
}
export async function mysqlResourceScanConnection(db: MySQLMetadataContext, storage: string, epoch: number) {
  const row = await db.one<{
    value: string;
  }>("SELECT value FROM panda_force_search_meta WHERE id=?", [resourceScanConnectionKey(storage)]);
  return row ? readScanConnection(row.value, epoch) : null;
}
