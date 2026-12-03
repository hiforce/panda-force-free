import type { EditorialProposal, EditorialSummaryBase } from "../../../shared/editorial/contracts.js";
import { editorialSummary } from "../../../shared/editorial/summary.js";
import { EditorialError } from "../errors.js";
import { editorialPayloadDigest, type EditorialStoredPayload } from "../proposal-records.js";

export interface EditorialHistoryRow extends EditorialStoredPayload {
  id: string;
  createdAt: number;
  sequence: number;
  applied: number;
}

export const editorialHistoryPageSize = 50;

export function encodeEditorialHistory(proposal: EditorialProposal): EditorialStoredPayload {
  const payload = JSON.stringify(editorialSummary(proposal));
  if (Buffer.byteLength(payload) > 8192) throw new EditorialError("invalidInput");
  return { payload, digest: editorialPayloadDigest(payload) };
}

export function readEditorialHistoryCursor(value: string | null): [number, number] {
  if (value === null) return [Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER];
  if (/^[a-zA-Z0-9_-]{1,128}$/.test(value)) {
    try {
      const parsed: unknown = JSON.parse(Buffer.from(value, "base64url").toString("utf8"));
      if (Array.isArray(parsed) && parsed.length === 2 && parsed.every((n) => Number.isSafeInteger(n) && n >= 0))
        return parsed as [number, number];
    } catch {
      // Invalid decoded JSON and invalid cursor fields use the same domain error.
    }
  }
  throw new EditorialError("invalidInput");
}

function readSummary(row: EditorialHistoryRow, documentId: string, projectId?: string) {
  if (editorialPayloadDigest(row.payload) === row.digest) {
    let summary: EditorialSummaryBase | null;
    try {
      summary = JSON.parse(row.payload);
    } catch {
      throw new EditorialError("unavailable", 503);
    }
    if (summary?.id === row.id && summary.source?.documentId === documentId && summary.source.projectId === projectId)
      return { ...summary, applied: !!row.applied };
  }
  throw new EditorialError("unavailable", 503);
}

/** Project only the requested page. The extra row is used to establish whether a cursor is needed. */
export function projectEditorialHistoryPage(
  rows: readonly EditorialHistoryRow[],
  documentId: string,
  projectId?: string,
) {
  const selected = rows.slice(0, editorialHistoryPageSize);
  const last = selected.at(-1);
  return {
    reviews: selected.map((row) => readSummary(row, documentId, projectId)),
    nextCursor:
      rows.length > editorialHistoryPageSize && last
        ? Buffer.from(JSON.stringify([last.createdAt, last.sequence])).toString("base64url")
        : null,
  };
}
