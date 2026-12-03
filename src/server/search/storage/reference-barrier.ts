import type { Database } from "bun:sqlite";

import { decodeReferenceBarrier, type ReferenceBarrierRow } from "./reference-policy.js";

export { referenceFloorKey, uncertainReferenceKey } from "./reference-policy.js";

export function readReferenceBarrier(db: Database) {
  const rows = db
    .query<ReferenceBarrierRow, []>(
      "SELECT id,value FROM search_meta WHERE id IN ('unverified-index-references','index-reference-orphan-floor')",
    )
    .all();
  return decodeReferenceBarrier(rows);
}
