import type { CreativeAsset, CreativeAssetPage } from "../../shared/creative/assets.js";
import type { DocumentAsset, DocumentRecord, DocumentRevision } from "../../shared/documents/contracts.js";

type MaterialDocument = Pick<DocumentRecord, "id" | "title" | "revisionId">;
type MaterialRevision = Pick<DocumentRevision, "id" | "content" | "locale" | "body" | "resources">;
type MaterialCreation = Pick<CreativeAsset, "id" | "version" | "title" | "kind" | "locale" | "source" | "resources">;

/** Each read must enforce the current owner's project access and any supplied version. */
export interface MemoryMaterialSources {
  listDocuments(project: string, offset: number): Promise<{ documents: MaterialDocument[]; nextOffset: number | null }>;
  document(project: string, id: string): Promise<{ document: MaterialDocument; revision: MaterialRevision }>;
  documentRevisionId(project: string, id: string): Promise<string>;
  documentAsset(project: string, id: string): Promise<Pick<DocumentAsset, "documentId" | "name" | "digest" | "size">>;
  readDocumentAsset(project: string, id: string): Promise<Uint8Array>;
  listCreations(
    project: string,
    cursor?: string,
  ): Promise<Pick<CreativeAssetPage, "nextCursor"> & { assets: MaterialCreation[] }>;
  creation(project: string, id: string, version: string): Promise<MaterialCreation>;
  readCreation(project: string, id: string, version: string, name?: string): Promise<Uint8Array | undefined>;
}
