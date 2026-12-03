import type {
  DocumentDetail,
  DocumentRecord,
  DocumentRevision,
  DocumentSpace,
} from "../../../shared/documents/contracts.js";
import type { DocumentPlacement, DocumentPlacementEvent } from "../../../shared/documents/placements.js";
import type { StorageMode, StorageResult, StorageTransaction, StorageValue } from "../../../shared/storage/session.js";

export interface PlacementPolicy {
  locales?: string[];
  metadataFields?: string[];
}

export interface PlacementDocuments<M extends StorageMode> {
  space(id: string): StorageResult<M, DocumentSpace>;
  detail(id: string): StorageResult<M, DocumentDetail>;
  documents: {
    isTrashed(id: string): StorageResult<M, boolean>;
    record(id: string): StorageResult<M, DocumentRecord>;
    revision(document: string, revision: string): StorageResult<M, DocumentRevision>;
  };
}

export interface PlacementStorage<M extends StorageMode> {
  atomic: StorageTransaction<M>["transaction"];
  get(id: string): StorageResult<M, DocumentPlacement>;
  find(id: string): StorageResult<M, DocumentPlacement | null>;
  list(kind: "documentId" | "spaceId", id: string): StorageResult<M, DocumentPlacement[]>;
  isLibrary(id: string): StorageResult<M, boolean>;
  insert(value: DocumentPlacement, actor: string): StorageResult<M, DocumentPlacement>;
  update(value: DocumentPlacement, expected: number, actor: string): StorageResult<M, DocumentPlacement>;
  remove(id: string, expected: number, actor: string): StorageResult<M, DocumentPlacement>;
  history(id: string): StorageResult<M, DocumentPlacementEvent[]>;
}

/** The original placement HTTP surface keeps its existing body and response contracts. */
export interface PlacementCommands {
  get(id: string): StorageValue<DocumentPlacement>;
  listForDocument(id: string): StorageValue<DocumentPlacement[]>;
  listForSpace(id: string): StorageValue<DocumentPlacement[]>;
  create(input: Record<string, unknown>, actor: string): StorageValue<DocumentPlacement>;
  update(id: string, input: Record<string, unknown>, actor: string): StorageValue<DocumentPlacement>;
  remove(id: string, version: unknown, actor: string): StorageValue<DocumentPlacement>;
  history(id: string): StorageValue<DocumentPlacementEvent[]>;
}
