import { FileOriginalQueries } from "../content-sources/reader.js";
import { createFileDocumentApplication, type FileDocumentOptions } from "../documents/files/application.js";
import type { OriginalObjectStorage } from "../object-storage/originals.js";
import type { CreativeAssetPurges } from "../creative/assets/purge.js";
import { FileCreativeAssets } from "../creative/assets/service.js";

export interface CreativeOriginalStorage {
  objects: OriginalObjectStorage;
  purges: CreativeAssetPurges;
}

/** All content adapters share the same project authority, including its per-operation lease checks. */
export function createFileContentServices(options: FileDocumentOptions, originalStorage?: CreativeOriginalStorage) {
  const documents = createFileDocumentApplication(options);
  return {
    ...documents,
    originals: new FileOriginalQueries(
      documents.projectContent,
      options.assetRoot,
      undefined,
      originalStorage?.objects,
    ),
    creations: new FileCreativeAssets(
      documents.projectContent,
      options.assetRoot,
      originalStorage?.objects,
      originalStorage?.purges,
    ),
  };
}
