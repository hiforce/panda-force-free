import type { MySQLMetadataContext } from "../../knowledge/storage/mysql-context.js";

import { decodeReferenceBarrier, type ReferenceBarrierRow } from "./reference-policy.js";

export { referenceFloorKey, uncertainReferenceKey } from "./reference-policy.js";

export async function mysqlReadReferenceBarrier(db: MySQLMetadataContext) {
  const rows = await db.all<ReferenceBarrierRow>(
    "SELECT id,value FROM panda_force_search_meta WHERE id IN ('unverified-index-references','index-reference-orphan-floor')",
    [],
  );
  return decodeReferenceBarrier(rows);
}
