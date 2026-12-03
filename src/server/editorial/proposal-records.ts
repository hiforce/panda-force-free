import { createHash } from "node:crypto";
import type {
  EditorialApplicationIntent,
  EditorialProposal,
  EditorialReceipt,
} from "../../shared/editorial/contracts.js";
import { stableJson } from "../../shared/stable-json.js";
import { EditorialError } from "./errors.js";

export interface EditorialStoredPayload {
  payload: string;
  digest: string;
}

export interface EditorialProposalRow extends EditorialStoredPayload {
  documentId: string;
  sourceProjectId: string | null;
}

export interface EditorialReceiptRow extends EditorialStoredPayload {
  selection: string;
}

export const editorialPayloadDigest = (payload: string) => createHash("sha256").update(payload).digest("hex");

export function assertEditorialProposal(row: EditorialProposalRow | null): asserts row is EditorialProposalRow {
  if (!row) throw new EditorialError("notFound", 404);
  if (editorialPayloadDigest(row.payload) !== row.digest) throw new EditorialError("unavailable", 503);
}

export function readEditorialProposal(
  row: EditorialProposalRow,
  application: EditorialReceiptRow | null,
  owner: string,
  id: string,
) {
  if (application && editorialPayloadDigest(application.payload) !== application.digest)
    throw new EditorialError("unavailable", 503);
  const proposal = JSON.parse(row.payload) as EditorialProposal,
    receipt = application ? (JSON.parse(application.payload) as EditorialReceipt) : null;
  if (
    proposal?.id !== id ||
    proposal.source?.documentId !== row.documentId ||
    (proposal.source.projectId ?? null) !== row.sourceProjectId
  )
    throw new EditorialError("unavailable", 503);
  if (
    receipt &&
    (receipt.proposalId !== id ||
      receipt.digest !== row.digest ||
      receipt.reviewer !== owner ||
      stableJson(receipt.source) !== stableJson(proposal.source) ||
      receipt.applied.documentId !== proposal.source.documentId ||
      receipt.applied.projectId !== proposal.source.projectId ||
      !Number.isSafeInteger(receipt.applied.version) ||
      receipt.applied.version < proposal.source.version ||
      (receipt.commit !== undefined && !/^[a-f0-9]{40}$/.test(receipt.commit)) ||
      JSON.stringify(receipt.selected) !== application!.selection)
  )
    throw new EditorialError("unavailable", 503);
  return { proposal, digest: row.digest, receipt, selection: application?.selection || null };
}

export function readEditorialIntent(
  row: EditorialStoredPayload | null,
  stored: ReturnType<typeof readEditorialProposal>,
  owner: string,
  id: string,
) {
  if (!row) return null;
  if (editorialPayloadDigest(row.payload) !== row.digest) throw new EditorialError("unavailable", 503);
  const intent = JSON.parse(row.payload) as EditorialApplicationIntent;
  if (
    intent.proposalId !== id ||
    intent.digest !== stored.digest ||
    intent.reviewer !== owner ||
    stableJson(intent.source) !== stableJson(stored.proposal.source) ||
    !Number.isSafeInteger(intent.appliedAt) ||
    intent.appliedAt < 0 ||
    !Array.isArray(intent.selected) ||
    !intent.selected.length ||
    intent.selected.length > 500 ||
    new Set(intent.selected).size !== intent.selected.length ||
    intent.selected.some((id) => typeof id !== "string" || !stored.proposal.edits.some((edit) => edit.id === id)) ||
    JSON.stringify(intent.selected) !== JSON.stringify(intent.selected.toSorted())
  )
    throw new EditorialError("unavailable", 503);
  return intent;
}

export function assertEditorialIntentReplay(previous: EditorialApplicationIntent, intent: EditorialApplicationIntent) {
  if (previous.digest !== intent.digest || JSON.stringify(previous.selected) !== JSON.stringify(intent.selected))
    throw new EditorialError("alreadyApplied", 409);
}
