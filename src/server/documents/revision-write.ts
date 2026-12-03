import { randomUUID } from "node:crypto";
import type { DocumentRecord } from "../../shared/documents/contracts.js";
import type { RichDocumentBody } from "../../shared/documents/rich-body.js";
import { contentHash } from "./content-hash.js";

export interface DraftRevisionInput {
  title: string;
  locale: string;
  content: string;
  body?: RichDocumentBody;
}

/** Snapshot the draft before native writes can yield to other callers. */
export function captureDraftRevision(input: DraftRevisionInput): DraftRevisionInput {
  const { title, locale, content, body } = input;
  return { title, locale, content, ...(body ? { body: structuredClone(body) } : {}) };
}

export interface PlannedDocumentRevision {
  id: string;
  documentId: string;
  number: number;
  contentHash: string;
  createdAt: number;
  input: DraftRevisionInput;
}

/** Compute the revision and its catalog projection once inside the selected database transaction. */
export function planDocumentRevision(
  documentId: string,
  number: number,
  input: DraftRevisionInput,
): PlannedDocumentRevision {
  const id = randomUUID();
  const createdAt = Date.now();
  return { id, documentId, number, contentHash: contentHash(input.content, input.body), createdAt, input };
}

export function documentRevisionValues(revision: PlannedDocumentRevision) {
  const { id, documentId, number, input, contentHash, createdAt } = revision;
  return [id, documentId, number, input.title, input.locale, input.content, contentHash, createdAt] as const;
}

export function newDocumentValues(
  spaceId: string,
  path: string,
  revision: PlannedDocumentRevision,
  importedHash: string | null,
) {
  const { id, documentId, input, contentHash, createdAt } = revision;
  return [
    documentId,
    spaceId,
    path,
    input.title,
    input.locale,
    id,
    contentHash,
    importedHash,
    importedHash ? revision.number : null,
    createdAt,
  ] as const;
}

export function updatedDocumentValues(
  document: Pick<DocumentRecord, "importedHash" | "importedRevision">,
  revision: PlannedDocumentRevision,
  importedHash?: string,
) {
  const { id, documentId, number, input, contentHash, createdAt } = revision;
  return [
    input.title,
    input.locale,
    number,
    id,
    contentHash,
    importedHash ?? document.importedHash,
    importedHash ? number : document.importedRevision,
    createdAt,
    documentId,
  ] as const;
}
