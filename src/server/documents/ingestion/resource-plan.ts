import { randomUUID } from "node:crypto";
import type {
  DocumentAsset,
  DocumentDetail,
  DocumentRecord,
  DocumentResourceBinding,
} from "../../../shared/documents/contracts.js";
import type { StagedImage } from "./images.js";

export function matchesImportedRevision(document: DocumentRecord, hash: string) {
  return document.revision === document.importedRevision && document.importedHash === hash;
}

/** Calculate ownership and revision intent before either native adapter writes any metadata. */
export function planIngestedResources(
  { document, revision }: DocumentDetail,
  images: readonly StagedImage[],
  available: readonly DocumentAsset[],
  unpublishedRevision: boolean,
) {
  const assets: Omit<DocumentAsset, "createdAt">[] = [];
  const resources: DocumentResourceBinding[] = [];
  const identity = ({ digest, name }: Pick<DocumentAsset, "digest" | "name">) => JSON.stringify([digest, name]);
  const byContent = new Map<string, Pick<DocumentAsset, "id" | "digest">>();
  for (const asset of available) {
    const key = identity(asset);
    if (!byContent.has(key)) byContent.set(key, asset);
  }
  for (const image of images) {
    const key = identity(image.asset);
    let asset = byContent.get(key);
    if (!asset) {
      const proposed = { ...image.asset, id: randomUUID(), documentId: document.id, alt: "" };
      byContent.set(key, proposed);
      assets.push(proposed);
      asset = proposed;
    }
    resources.push({ source: image.source, sourcePath: image.sourcePath, assetId: asset.id, digest: asset.digest });
  }
  resources.sort((a, b) => (a.source < b.source ? -1 : a.source > b.source ? 1 : 0));
  const existing = revision.resources ?? [];
  const unchanged =
    existing.length === resources.length &&
    resources.every((item) =>
      existing.some(
        (previous) =>
          previous.source === item.source &&
          previous.sourcePath === item.sourcePath &&
          previous.assetId === item.assetId &&
          previous.digest === item.digest,
      ),
    );
  const action = unchanged ? "none" : unpublishedRevision ? "replace" : "save";
  const importedHash = matchesImportedRevision(document, document.contentHash) ? document.contentHash : undefined;
  return { assets, resources, action, importedHash };
}
