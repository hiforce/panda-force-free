import type { DocumentFolder } from "../../shared/documents/contracts.js";
import { DocumentError } from "./errors.js";

type Location = { id: string; path: string };

export const nestedFolder = (path: string, root: string) => path === root || path.startsWith(root + "/");
export const folderParent = (path: string) => path.split("/").slice(0, -1).join("/");
const comparablePath = (path: string) => path.normalize("NFC").toLowerCase();

export function folderAncestorsToEnsure(folders: readonly DocumentFolder[], path: string) {
  const segments = path.split("/");
  const ancestors = segments.map((_, index) => segments.slice(0, index + 1).join("/"));
  const existing = new Set(folders.map((folder) => folder.path));
  const missing = ancestors.filter((ancestor) => !existing.has(ancestor));
  if (folders.length + missing.length > 1000) throw new DocumentError("tooManyFolders", 409);
  for (const ancestor of ancestors)
    if (folders.some(({ path }) => path !== ancestor && comparablePath(path) === comparablePath(ancestor)))
      throw new DocumentError("duplicate", 409);
  return ancestors;
}

export function requireFolderVersion(folders: readonly DocumentFolder[], path: string, expected: number) {
  const folder = folders.find((entry) => entry.path === path);
  if (!folder) throw new DocumentError("notFound", 404);
  if (folder.version !== expected) throw new DocumentError("conflict", 409);
  return folder;
}

function relocate(
  locations: readonly Location[],
  from: string,
  to: string,
  within: (path: string) => boolean,
): Location[] {
  const reserved = new Set(locations.filter(({ path }) => !within(path)).map(({ path }) => comparablePath(path)));
  const moved = locations
    .filter(({ path }) => within(path))
    .map(({ id, path }) => ({ id, path: to + path.slice(from.length) }));
  if (moved.some(({ path }) => reserved.has(comparablePath(path)))) throw new DocumentError("duplicate", 409);
  return moved;
}

/** Validate folder and document locations within the caller's native transaction. */
export function relocateFolders(folders: readonly DocumentFolder[], from: string, to: string) {
  if (nestedFolder(to, from)) throw new DocumentError("invalidInput");
  return relocate(folders, from, to, (path) => nestedFolder(path, from));
}

export function relocateFolderDocuments(documents: readonly Location[], from: string, to: string) {
  return relocate(documents, from, to, (path) => path.startsWith(from + "/"));
}
