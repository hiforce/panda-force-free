import { createHash } from "node:crypto";
import { EditorialError } from "../errors.js";
import {
  EditorialLeaseLost,
  type EditorialJobRecord,
  type EditorialJobRow,
  type EditorialJobSpec,
} from "./contracts.js";

export const editorialJobDigest = (payload: string) => createHash("sha256").update(payload).digest("hex");

export function readEditorialJobRecord(row: EditorialJobRow): EditorialJobRecord {
  if (editorialJobDigest(row.payload) !== row.digest) throw new EditorialError("unavailable", 503);
  const spec = JSON.parse(row.payload) as EditorialJobSpec;
  if (
    spec.id !== row.id ||
    spec.source.ref.documentId !== row.documentId ||
    (spec.source.ref.projectId ?? null) !== row.sourceProjectId
  )
    throw new EditorialError("unavailable", 503);
  return {
    row,
    spec,
    job: {
      id: row.id,
      source: spec.source.ref,
      mode: spec.mode,
      profile: spec.profile,
      state: row.state,
      attempts: row.attempts,
      generation: row.generation,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
      proposalId: row.proposalId,
      failure: row.failure,
    },
  };
}

export function assertEditorialJobLease(current: EditorialJobRow, token: string, now: number) {
  if (current.state !== "running" || current.leaseToken !== token || (current.leaseUntil || 0) <= now)
    throw new EditorialLeaseLost("leaseLost");
}
