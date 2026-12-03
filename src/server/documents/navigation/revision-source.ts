import type { DocumentDetail, DocumentRevisionReference } from "../../../shared/documents/contracts.js";
import type { DocumentTreeReceipt, ProjectDocumentTree } from "../../../shared/documents/navigation.js";
import type { RichDocumentBody } from "../../../shared/documents/rich-body.js";
import type { DocumentCreationSource } from "../creation-port.js";
import { documentInput, text } from "../validation.js";
import { DocumentError } from "../errors.js";
import { navigationRequest } from "./validation.js";
export function sourceRevisionInput(value: unknown, identity: string) {
  const row = documentInput(value, ["id", "projectId", "base"]),
    base = documentInput(row.base, ["documentId", "revisionId", "version", "contentHash"]);
  const version = base.version,
    contentHash = text(base.contentHash, 64);
  if (!Number.isSafeInteger(version) || Number(version) < 1 || !/^[a-f0-9]{64}$/.test(contentHash))
    throw new DocumentError("invalidInput");
  const result = {
    id: text(row.id, 128),
    projectId: text(row.projectId, 128),
    base: {
      documentId: text(base.documentId, 128),
      revisionId: text(base.revisionId, 128),
      version: Number(version),
      contentHash,
    },
  };
  return {
    ...result,
    request: navigationRequest({ kind: "saved-source-revision", ...result, source: text(identity, 1000) }),
  };
}
export function documentRevisionReference(detail: DocumentDetail): DocumentRevisionReference {
  const record = detail.document;
  return {
    documentId: record.id,
    revisionId: record.revisionId,
    version: record.revision,
    contentHash: record.contentHash,
  };
}
export function assertSourceRevision(detail: DocumentDetail, base: DocumentRevisionReference) {
  const current = documentRevisionReference(detail);
  if (Object.keys(current).some((key) => current[key as keyof typeof current] !== base[key as keyof typeof base]))
    throw new DocumentError("conflict", 409);
}
export type DocumentSourceRevisionReceipt = DocumentTreeReceipt & { sourceRevision: DocumentRevisionReference };
export function sourceRevisionReceipt(receipt: DocumentTreeReceipt): DocumentSourceRevisionReceipt {
  const row = receipt as DocumentSourceRevisionReceipt,
    base = row.sourceRevision;
  if (
    !base ||
    base.documentId !== receipt.documentId ||
    typeof base.revisionId !== "string" ||
    !base.revisionId ||
    !Number.isSafeInteger(base.version) ||
    base.version < 1 ||
    !/^[a-f0-9]{64}$/.test(base.contentHash)
  )
    throw new DocumentError("sourceUnavailable", 503);
  return row;
}

/** Source work runs only after a receipt check and outside either database transaction. */
export async function finishSourceNavigation<Replay, Change>(
  prior: Replay | null,
  source: DocumentCreationSource,
  authorize: (() => void | Promise<void>) | undefined,
  apply: (body: RichDocumentBody) => Change,
) {
  if (prior) return prior;
  const seed = await source.prepare();
  if (seed.images.length) throw new DocumentError("invalidImage");
  await authorize?.();
  return apply(seed.body);
}

export function sourceRevisionValues(
  spaceId: string,
  tree: ProjectDocumentTree,
  current: DocumentDetail,
  base: DocumentRevisionReference,
  body: RichDocumentBody,
) {
  if (current.document.spaceId !== spaceId || !tree.nodes.some((node) => node.documentId === base.documentId))
    throw new DocumentError("notFound", 404);
  assertSourceRevision(current, base);
  return { revision: base.version, title: current.revision.title, locale: current.revision.locale, body };
}

export function sourceRevisionChange(
  id: string,
  documentId: string,
  treeVersion: number,
  saved: DocumentDetail,
): DocumentSourceRevisionReceipt {
  return {
    id,
    documentId,
    affectedDocumentIds: [documentId],
    treeVersion: treeVersion + 1,
    restoredToRoot: false,
    sourceRevision: documentRevisionReference(saved),
  };
}
