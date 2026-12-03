import type { FileCreativeAssetReader } from "../../creative/assets/reader.js";
import { storeDocumentBlob } from "../../documents/blob-store.js";
import type { FileDocumentAssets } from "../../documents/files/assets.js";
import type { FileDocumentQueries } from "../../documents/files/queries.js";
import { MemoryMaterialStore } from "../materials.js";

type ScopedMaterialReaders = {
  creations: Pick<FileCreativeAssetReader, "list" | "resource">;
  queries: Pick<FileDocumentQueries, "detail" | "record" | "savedRecords">;
  assets: Pick<FileDocumentAssets, "metadata" | "content">;
};

export function fileMemoryMaterials(root: string, scope: (owner: string) => ScopedMaterialReaders) {
  return new MemoryMaterialStore(
    root,
    (owner) => {
      const { creations, queries, assets } = scope(owner);
      return {
        listDocuments: (project, offset) => queries.savedRecords(project, offset),
        document: (project, id) => queries.detail(project, id),
        documentRevisionId: async (project, id) => (await queries.record(project, id)).revisionId,
        documentAsset: (project, id) => assets.metadata(project, id),
        readDocumentAsset: async (project, id) => (await assets.content(project, id)).bytes,
        listCreations: (project, cursor) => creations.list(project, cursor),
        creation: async (project, id, version) =>
          (await creations.resource(project, id, { version, select: () => ({ head: true }) })).asset,
        readCreation: async (project, id, version, name) =>
          (await creations.resource(project, id, { version, name })).bytes,
      };
    },
    storeDocumentBlob,
  );
}
