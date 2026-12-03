import { emptyRichBody } from "../../../shared/documents/rich-body.js";
import {
  DOCUMENT_TREE_LIMITS,
  validateDocumentTree,
  type DocumentTreeReceipt,
  type ProjectDocumentTree,
} from "../../../shared/documents/navigation.js";
import { isRecord } from "../../../shared/records.js";
import type { DocumentCreationSource } from "../creation-port.js";
import { DocumentError } from "../errors.js";
import { richDocumentInput } from "../rich-codec.js";
import { expectedVersion, localeText, text } from "../validation.js";
import { navigationInput, navigationRequest, navigationTarget, navigationVersion } from "./validation.js";

export type NavigationCommand = ReturnType<typeof navigationInput>;
export type NavigationOutcome = Pick<DocumentTreeReceipt, "documentId" | "affectedDocumentIds" | "restoredToRoot">;

const identity = ({ id, projectId, version }: NavigationCommand) => ({ id, projectId, version });
const parent = (value: unknown) => (value === undefined || value === null ? null : text(value, 128));

export function readNavigationTrashCursor(cursor?: string) {
  if (cursor === undefined) return null;
  try {
    if (cursor.length > 512 || !/^[A-Za-z0-9_-]+$/.test(cursor)) throw new Error("Invalid cursor");
    const fields: unknown = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8"));
    if (!isRecord(fields) || Object.keys(fields).length !== 2) throw new Error("Invalid cursor");
    return { deletedAt: navigationVersion(fields.deletedAt), documentId: text(fields.documentId, 128) };
  } catch {
    throw new DocumentError("invalidInput");
  }
}

export function sourceCreationCommand(
  value: unknown,
  input: Pick<DocumentCreationSource, "identity">,
  append: boolean,
) {
  if (!isRecord(value)) throw new DocumentError("invalidInput");
  const fields = { ...value };
  let minimum: number | undefined;
  if (append) {
    if (Object.hasOwn(fields, "treeVersion")) throw new DocumentError("invalidInput");
    minimum = navigationVersion(fields.minimumTreeVersion ?? 0);
    delete fields.minimumTreeVersion;
    fields.treeVersion = 0;
  }
  if (Object.hasOwn(fields, "body")) throw new DocumentError("invalidInput");
  const source = text(input.identity, 1000),
    command = navigationInput(fields, ["parentId", "title", "locale"]),
    request = navigationRequest({
      kind: "create",
      ...identity(command),
      version: minimum ?? command.version,
      parentId: parent(fields.parentId),
      title: text(fields.title, 200),
      locale: localeText(fields.locale),
      source,
      ...(minimum === undefined ? {} : { append: true }),
    });
  return { command, fields, minimum, request, source };
}

export function creationValues(command: NavigationCommand, owner: string, source?: string, minimum?: number) {
  const input = command.input;
  const title = text(input.title, 200),
    locale = localeText(input.locale),
    parentId = parent(input.parentId);
  const body = richDocumentInput(input.body === undefined ? emptyRichBody() : input.body);
  // A new document cannot already own an attachment. Asset ingestion is a separate authorized operation.
  if (body.images.length) throw new DocumentError("invalidImage");
  const actor = text(owner, 200);
  const request = navigationRequest({
    kind: "create",
    ...identity(command),
    version: minimum ?? command.version,
    parentId,
    title,
    locale,
    ...(source ? { source, ...(minimum === undefined ? {} : { append: true }) } : { body: body.body }),
  });
  return { body: body.body, parentId, title, locale, actor, request };
}

export function moveCommand(value: unknown) {
  const command = navigationInput(value, ["documentId", "target"]),
    documentId = text(command.input.documentId, 128),
    target = navigationTarget(command.input.target);
  return {
    command,
    documentId,
    target,
    request: navigationRequest({ kind: "move", ...identity(command), documentId, target }),
  };
}

export function renameCommand(value: unknown) {
  const command = navigationInput(value, ["documentId", "title", "revision"]),
    documentId = text(command.input.documentId, 128),
    title = text(command.input.title, 200),
    revision = expectedVersion(command.input.revision);
  return {
    command,
    documentId,
    title,
    revision,
    request: navigationRequest({ kind: "rename", ...identity(command), documentId, title, revision }),
  };
}

export function trashCommand(value: unknown) {
  const command = navigationInput(value, ["documentId", "revision"]),
    documentId = text(command.input.documentId, 128),
    revision = expectedVersion(command.input.revision);
  return {
    command,
    documentId,
    revision,
    request: navigationRequest({ kind: "trash", ...identity(command), documentId, revision }),
  };
}

export function restoreCommand(value: unknown) {
  const command = navigationInput(value, ["documentId", "toRoot"]),
    documentId = text(command.input.documentId, 128);
  if (command.input.toRoot !== undefined && typeof command.input.toRoot !== "boolean")
    throw new DocumentError("invalidInput");
  const toRoot = command.input.toRoot === true;
  return {
    command,
    documentId,
    toRoot,
    request: navigationRequest({ kind: "restore", ...identity(command), documentId, toRoot }),
  };
}

export function activeTreeNode(tree: ProjectDocumentTree, documentId: string) {
  const node = tree.nodes.find((candidate) => candidate.documentId === documentId);
  if (!node) throw new DocumentError("notFound", 404);
  return node;
}

export function activeTreeNodes(rows: readonly (ProjectDocumentTree["nodes"][number] & { trashed: boolean })[]) {
  const nodes = rows.filter((node) => !node.trashed).map(({ trashed: _trashed, ...node }) => node);
  validateDocumentTree(nodes);
  return nodes;
}

export function assertInsertion(tree: ProjectDocumentTree, parentId: string | null) {
  if (tree.nodes.length >= DOCUMENT_TREE_LIMITS.documents) throw new DocumentError("tooManyDocuments", 409);
  if (parentId !== null) activeTreeNode(tree, parentId);
}
