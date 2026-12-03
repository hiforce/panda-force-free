import type { Database } from "bun:sqlite";
import type { IndexResourceAllocation } from "../resources/contracts.js";
import type { IndexReference } from "../ports.js";
import { readReferenceBarrier } from "./reference-barrier.js";
import {
  allowsResourceActivation,
  maximumSearchReferenceScopes,
  referencesAllocation,
  type ActiveSearchReferenceRow,
} from "./reference-policy.js";

export function resourceReferenced(db: Database, name: string) {
  if (readReferenceBarrier(db).uncertain) return true;
  const rows = db
    .query<ActiveSearchReferenceRow, []>(
      `SELECT key,active,source FROM search_scopes WHERE active IS NOT NULL LIMIT ${maximumSearchReferenceScopes + 1}`,
    )
    .all();
  return referencesAllocation(db, rows, name);
}

/** Activation and retirement claims use the same SQLite writer transaction, including component reuse. */
export function resourceActivationAllowed(db: Database, reference: IndexReference) {
  const rows = db
    .query<IndexResourceAllocation, [string]>("SELECT * FROM search_resources WHERE name=?")
    .all(reference.name);
  return allowsResourceActivation(rows, reference);
}
