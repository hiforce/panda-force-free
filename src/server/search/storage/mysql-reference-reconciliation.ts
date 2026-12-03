import type { MySQLMetadataContext } from "../../knowledge/storage/mysql-context.js";

import type { SearchJobRow } from "../state.js";
import {
  maximumSearchReferenceScopes,
  reconciledSearchReferenceFloor,
  validActiveSearchReference,
} from "./reference-policy.js";
import { MySQLSearchProjectPolicies } from "./mysql-project-policies.js";
import { mysqlReadReferenceBarrier, referenceFloorKey, uncertainReferenceKey } from "./mysql-reference-barrier.js";
/** The complete bounded proof and guard release share one writer transaction; no asynchronous snapshot can clear a later event. */
export async function mysqlReconcileIndexReferences(db: MySQLMetadataContext, now = Date.now) {
  return await db.atomic(async () => {
    const barrier = await mysqlReadReferenceBarrier(db);
    if (!barrier.uncertain) return false;
    const rows = await db.all<SearchJobRow>(
        `SELECT * FROM panda_force_search_scopes ORDER BY \`key\` LIMIT ${maximumSearchReferenceScopes + 1}`,
        [],
      ),
      policies = new MySQLSearchProjectPolicies(db, now);
    if (rows.length > maximumSearchReferenceScopes) return false;
    for (const row of rows) {
      if (!(await policies.valid(row)) || !validActiveSearchReference(row)) return false;
    }
    const floor = reconciledSearchReferenceFloor(barrier.floor, now());
    if (floor === null) return false;
    await db.execute(
      "INSERT INTO panda_force_search_meta(id,value) VALUES(?,?) ON DUPLICATE KEY UPDATE value=VALUES(value)",
      [referenceFloorKey, String(floor)],
    );
    await db.execute("DELETE FROM panda_force_search_meta WHERE id=?", [uncertainReferenceKey]);
    return true;
  });
}
