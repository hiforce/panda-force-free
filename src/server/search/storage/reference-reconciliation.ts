import type { Database } from "bun:sqlite";
import type { SearchJobRow } from "../state.js";
import {
  maximumSearchReferenceScopes,
  reconciledSearchReferenceFloor,
  validActiveSearchReference,
} from "./reference-policy.js";
import { SearchProjectPolicies } from "./project-policies.js";
import { readReferenceBarrier, referenceFloorKey, uncertainReferenceKey } from "./reference-barrier.js";

/** The complete bounded proof and guard release share one writer transaction; no asynchronous snapshot can clear a later event. */
export function reconcileIndexReferences(db: Database, now = Date.now) {
  return db
    .transaction(() => {
      const barrier = readReferenceBarrier(db);
      if (!barrier.uncertain) return false;
      const rows = db
          .query<SearchJobRow, []>(`SELECT * FROM search_scopes ORDER BY key LIMIT ${maximumSearchReferenceScopes + 1}`)
          .all(),
        policies = new SearchProjectPolicies(db, now);
      if (
        rows.length > maximumSearchReferenceScopes ||
        rows.some((row) => !policies.valid(row) || !validActiveSearchReference(row))
      )
        return false;
      const floor = reconciledSearchReferenceFloor(barrier.floor, now());
      if (floor === null) return false;
      db.query("INSERT OR REPLACE INTO search_meta VALUES(?,?)").run(referenceFloorKey, String(floor));
      db.query("DELETE FROM search_meta WHERE id=?").run(uncertainReferenceKey);
      return true;
    })
    .immediate();
}
