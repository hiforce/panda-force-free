import {
  StorageSession,
  type StorageMode,
  type StorageResult,
  type StorageTransaction,
  type StorageValue,
} from "../../../shared/storage/session.js";
export type { StorageValue } from "../../../shared/storage/session.js";
import type { DocumentDetail, DocumentRecord, DocumentSpace } from "../../../shared/documents/contracts.js";
import type {
  DocumentTreePlacement,
  DocumentTreeReceipt,
  DocumentTreeTrashPage,
  ProjectDocumentTree,
} from "../../../shared/documents/navigation.js";

export type NavigationStorageMode = StorageMode;
export type NavigationResult<M extends NavigationStorageMode, T> = StorageResult<M, T>;

type TreeRow = ProjectDocumentTree["nodes"][number] & { trashed: boolean };
type TreeCursor = { deletedAt: number; documentId: string };
// A void-only function signature accepts a Promise-returning implementation in TypeScript.
type NavigationWrite<M extends NavigationStorageMode> = NavigationResult<M, void | undefined>;

export interface NavigationStorage<M extends NavigationStorageMode> extends StorageTransaction<M> {
  reconcileTransaction<T>(projectId: string, work: () => NavigationResult<M, T>): NavigationResult<M, T>;
  rows(spaceId: string): NavigationResult<M, TreeRow[]>;
  version(spaceId: string): NavigationResult<M, number | null>;
  trashPage(spaceId: string, after: TreeCursor | null): NavigationResult<M, DocumentTreeTrashPage>;
  receipt(spaceId: string, owner: string, id: string, request: string): NavigationResult<M, DocumentTreeReceipt | null>;
  recordOperation(
    spaceId: string,
    owner: string,
    id: string,
    request: string,
    documentId: string,
    result: DocumentTreeReceipt,
  ): NavigationWrite<M>;
  bump(spaceId: string, expected: number): NavigationWrite<M>;
  insert(spaceId: string, node: DocumentTreePlacement): NavigationWrite<M>;
  replace(spaceId: string, placements: DocumentTreePlacement[]): NavigationWrite<M>;
  retire(spaceId: string, ids: string[], operationId: string): NavigationWrite<M>;
  revive(ids: string[]): NavigationWrite<M>;
  tombstone(
    spaceId: string,
    documentId: string,
  ): NavigationResult<M, (DocumentTreePlacement & { operationId: string }) | null>;
  tombstones(spaceId: string, operationId: string): NavigationResult<M, DocumentTreePlacement[]>;
  origins(spaceId: string): NavigationResult<M, Map<string, string>>;
  origin(spaceId: string, path: string, documentId: string): NavigationWrite<M>;
  initialize(spaceId: string, placements: DocumentTreePlacement[]): NavigationResult<M, boolean>;
  unregistered(spaceId: string): NavigationResult<M, DocumentRecord[]>;
  forgetTombstones(ids: string[]): NavigationWrite<M>;
}

export interface NavigationDocuments<M extends NavigationStorageMode> {
  createDocument(input: Record<string, unknown>): NavigationResult<M, DocumentDetail>;
  renameDocument(id: string, title: string, revision: number): NavigationResult<M, DocumentDetail>;
  detail(id: string): NavigationResult<M, DocumentDetail>;
  saveDocument(id: string, input: unknown): NavigationResult<M, DocumentDetail>;
  documents: {
    record(id: string): NavigationResult<M, DocumentRecord>;
    isTrashed(id: string): NavigationResult<M, boolean>;
  };
}

export interface NavigationLibrary<M extends NavigationStorageMode> {
  get(projectId: string): NavigationResult<M, DocumentSpace | null>;
  ensure(projectId: string, locale: string): NavigationResult<M, DocumentSpace>;
  overview(projectId: string): NavigationResult<M, { folders: readonly { path: string }[] }>;
}

export interface NavigationBootstrap<M extends NavigationStorageMode> {
  ensure(projectId: string): NavigationResult<M, DocumentSpace | null>;
  withReconciledTree<T>(
    projectId: string,
    work: (space: DocumentSpace | null) => StorageValue<T>,
  ): NavigationResult<M, T>;
}

export class NavigationStorageSession<M extends NavigationStorageMode> extends StorageSession<M> {
  constructor(
    mode: M,
    readonly repository: NavigationStorage<M>,
  ) {
    super(mode, repository, "navigation");
  }
  reconcileTransaction<T>(projectId: string, work: () => StorageValue<T>): NavigationResult<M, T> {
    return this.repository.reconcileTransaction(projectId, () => this.run(work));
  }
}
