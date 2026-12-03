import { createHash } from "node:crypto";
import { admittedKnowledgeReceipt, knowledgeCatalogProjection } from "../../../shared/knowledge/catalog.js";
import { knowledgeId } from "../../../shared/knowledge/primitives.js";
import { stableJson } from "../../../shared/stable-json.js";
import type {
  KnowledgeAdmission,
  KnowledgeCatalogEntry,
  KnowledgeCatalogProjection,
  KnowledgeCatalogSelection,
} from "../catalog/contracts.js";
import { KnowledgeTaskError } from "../tasks/contracts.js";

export const knowledgeValueDigest = (value: unknown) => createHash("sha256").update(stableJson(value)).digest("hex");

export interface CatalogRow {
  taskId: string;
  owner: string;
  project: string;
  outputDigest: string;
  inputDigest: string;
  result: string;
  storedOutput: string | null;
  projection: string | null;
  digest: string | null;
}

function admission(row: CatalogRow): KnowledgeAdmission {
  return {
    taskId: row.taskId,
    owner: row.owner,
    project: row.project,
    outputDigest: row.outputDigest,
    inputDigest: row.inputDigest,
    receipt: admittedKnowledgeReceipt(JSON.parse(row.result)),
  };
}
function entry(row: CatalogRow): KnowledgeCatalogEntry | null {
  if (!row.projection || row.storedOutput !== row.outputDigest) return null;
  try {
    const projection = knowledgeCatalogProjection(JSON.parse(row.projection)),
      accepted = admission(row);
    if (
      knowledgeValueDigest(projection) !== row.digest ||
      projection.taskId !== accepted.taskId ||
      projection.id !== accepted.receipt.id ||
      projection.version !== accepted.receipt.version
    )
      return null;
    return { ...accepted, projection };
  } catch {
    return null;
  }
}
export function decodeCatalogRows(rows: readonly CatalogRow[]): KnowledgeCatalogSelection {
  const entries: KnowledgeCatalogEntry[] = [],
    missing: KnowledgeAdmission[] = [];
  let incomplete = false;
  for (const row of rows) {
    const value = entry(row);
    if (value) entries.push(value);
    else {
      incomplete = true;
      try {
        missing.push(admission(row));
      } catch {}
    }
  }
  return { entries, incomplete, missing };
}

export function catalogLookupIds(taskIds: readonly string[]) {
  if (taskIds.length > 1000) throw new KnowledgeTaskError("budget");
  return [...new Set(taskIds.map(knowledgeId))];
}

export function catalogPage(rows: readonly CatalogRow[], limit: number) {
  const hasMore = rows.length > limit;
  const page = hasMore ? rows.slice(0, limit) : rows;
  return { ...decodeCatalogRows(page), next: hasMore ? page.at(-1)!.taskId : null, scanned: page.length };
}

export function createCatalogScan() {
  const selection: KnowledgeCatalogSelection = { entries: [], incomplete: false, missing: [] };
  let scanned = 0;
  const cursors = new Set<string>();
  return {
    selection,
    add(page: ReturnType<typeof catalogPage>) {
      selection.entries.push(...page.entries);
      selection.missing.push(...page.missing);
      selection.incomplete ||= page.incomplete;
      // Invalid admissions also count toward the bounded snapshot budget.
      scanned += page.scanned;
      if (scanned > 10000) throw new KnowledgeTaskError("budget");
      if (page.next) {
        if (cursors.has(page.next)) throw new KnowledgeTaskError("conflict");
        cursors.add(page.next);
      }
    },
  };
}

export function requireCatalogPage(after: string, limit: number) {
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 128 || (after && knowledgeId(after) !== after))
    throw new KnowledgeTaskError("invalidInput");
}

export function decodeCatalogCandidates(rows: readonly CatalogRow[]) {
  const admissions: KnowledgeAdmission[] = [];
  let invalid = 0;
  for (const row of rows) {
    try {
      admissions.push(admission(row));
    } catch {
      invalid++;
    }
  }
  return { admissions, invalid, cursor: rows.at(-1)?.taskId ?? "" };
}

export function matchesCatalogReceipt(row: CatalogRow | null | undefined, accepted: KnowledgeAdmission) {
  return row != null && stableJson(admission(row).receipt) === stableJson(accepted.receipt);
}

export function catalogEntryForReceipt(row: CatalogRow | null | undefined, accepted: KnowledgeAdmission) {
  try {
    if (!row || !matchesCatalogReceipt(row, accepted)) return null;
  } catch {
    return null;
  }
  return entry(row);
}

export function validatedCatalogProjection(accepted: KnowledgeAdmission, value: KnowledgeCatalogProjection) {
  const projection = knowledgeCatalogProjection(value);
  if (
    projection.taskId !== accepted.taskId ||
    projection.id !== accepted.receipt.id ||
    projection.version !== accepted.receipt.version
  )
    throw new KnowledgeTaskError("conflict");
  return projection;
}

export function catalogProjectionBindings(accepted: KnowledgeAdmission, projection: KnowledgeCatalogProjection) {
  return [accepted.taskId, accepted.outputDigest, stableJson(projection), knowledgeValueDigest(projection)] as const;
}
