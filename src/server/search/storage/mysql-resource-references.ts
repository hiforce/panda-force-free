import type { MySQLMetadataContext } from "../../knowledge/storage/mysql-context.js";
import type { IndexResourceAllocation } from "../resources/contracts.js";
import type { IndexReference } from "../ports.js";
import { mysqlReadReferenceBarrier } from "./mysql-reference-barrier.js";
import {
  allowsResourceActivation,
  maximumSearchReferenceScopes,
  referencesAllocation,
  type ActiveSearchReferenceRow,
} from "./reference-policy.js";

export async function mysqlResourceReferenced(db: MySQLMetadataContext, name: string) {
  if ((await mysqlReadReferenceBarrier(db)).uncertain) return true;
  const rows = await db.all<ActiveSearchReferenceRow>(
    `SELECT \`key\`,active,source FROM panda_force_search_scopes WHERE active IS NOT NULL LIMIT ${maximumSearchReferenceScopes + 1}`,
    [],
  );
  return referencesAllocation(db, rows, name);
}

export async function mysqlResourceActivationAllowed(db: MySQLMetadataContext, reference: IndexReference) {
  const rows = await db.all<IndexResourceAllocation>("SELECT * FROM panda_force_search_resources WHERE name=?", [
    reference.name,
  ]);
  return allowsResourceActivation(rows, reference);
}
