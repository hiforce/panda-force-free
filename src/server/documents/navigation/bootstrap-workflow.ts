import { randomUUID } from "node:crypto";
import type { DocumentRecord, DocumentSpace } from "../../../shared/documents/contracts.js";
import {
  DOCUMENT_TREE_LIMITS,
  DocumentTreeError,
  validateDocumentTree,
  type DocumentTreePlacement,
} from "../../../shared/documents/navigation.js";
import { insertTreeNodes, liftRemovedNodes } from "../../../shared/documents/navigation-structure.js";
import { emptyRichBody } from "../../../shared/documents/rich-body.js";
import { DocumentError } from "../errors.js";
import { navigationGuard, navigationRequest } from "./validation.js";
import type {
  NavigationDocuments,
  NavigationLibrary,
  NavigationStorageMode,
  NavigationStorageSession,
  StorageValue,
} from "./workflow-store.js";

export const treePlacements = (rows: readonly DocumentTreePlacement[]): DocumentTreePlacement[] =>
  rows.map(({ documentId, parentId, position }) => ({ documentId, parentId, position }));
const parentPath = (path: string) => path.split("/").slice(0, -1).join("/");

function title(value: string) {
  let output = "";
  for (const part of new Intl.Segmenter("und", { granularity: "grapheme" }).segment(value)) {
    if (output.length + part.segment.length > 200) break;
    output += part.segment;
  }
  return output.trim() || "Document";
}

function storedFolderPaths(paths: string[], originals: DocumentRecord[]) {
  const folders = new Set<string>();
  for (const path of [...paths, ...originals.map((document) => parentPath(document.path))]) {
    const parts = path.split("/").filter(Boolean);
    parts.forEach((_, index) => folders.add(parts.slice(0, index + 1).join("/")));
  }
  if (originals.length + folders.size > DOCUMENT_TREE_LIMITS.documents)
    throw new DocumentError("tooManyDocuments", 409);
  return [...folders].sort((a, b) => a.split("/").length - b.split("/").length || a.localeCompare(b, "en"));
}

function deletionGroups(placements: DocumentTreePlacement[], removed: ReadonlySet<string>) {
  validateDocumentTree(placements);
  const known = new Map(placements.map((node) => [node.documentId, node]));
  const groups = new Map<string, string[]>();
  for (const id of removed) {
    let root = id;
    let parent = known.get(root)!.parentId;
    while (parent && removed.has(parent)) {
      root = parent;
      parent = known.get(root)!.parentId;
    }
    const group = groups.get(root) ?? [];
    group.push(id);
    groups.set(root, group);
  }
  return groups;
}

function reconcilePlacements(base: DocumentTreePlacement[], additions: DocumentTreePlacement[]) {
  try {
    return insertTreeNodes(base, additions);
  } catch (error) {
    if (!(error instanceof DocumentTreeError)) throw error;
    const pending = new Set(additions.map((node) => node.documentId));
    for (const node of additions) {
      if (node.parentId === null || !pending.has(node.parentId)) node.parentId = null;
    }
    return insertTreeNodes(base, additions);
  }
}

/** Migration and reconciliation only inspect metadata for existing documents. */
export class NavigationBootstrapWorkflow<M extends NavigationStorageMode> {
  constructor(
    private session: NavigationStorageSession<M>,
    private library: NavigationLibrary<M>,
    private documents: NavigationDocuments<M>,
  ) {}

  ensure(projectId: string) {
    return this.withReconciledTree(projectId, (space) => space);
  }

  withReconciledTree<T>(projectId: string, work: (space: DocumentSpace | null) => StorageValue<T>) {
    return this.session.reconcileTransaction(projectId, () =>
      this.session.step(this.library.get(projectId), (space) => {
        if (!space) return work(null);
        if (space.projectId !== projectId) throw new DocumentError("notFound", 404);
        const prepared = navigationGuard(() =>
          this.session.step(this.initializeTree(projectId, space), () =>
            this.session.step(this.reconcileDeletion(space.id), () => this.registerNewDocuments(space.id)),
          ),
        );
        return this.session.step(prepared, () => work(space));
      }),
    );
  }

  private initializeTree(projectId: string, space: DocumentSpace) {
    const repo = this.session.repository;
    return this.session.step(repo.version(space.id), (version) => {
      if (version !== null) return;
      return this.session.step(repo.unregistered(space.id), (originals) =>
        this.session.step(this.library.overview(projectId), ({ folders }) => {
          const paths = storedFolderPaths(
            folders.map(({ path }) => path),
            originals,
          );
          return this.convertFolders(space, paths, originals);
        }),
      );
    });
  }

  private convertFolders(space: DocumentSpace, paths: string[], originals: DocumentRecord[]) {
    const repo = this.session.repository;
    const origins = new Map<string, string>();
    const placements: DocumentTreePlacement[] = [];
    const counts = new Map<string | null, number>();
    const append = (documentId: string, path: string) => {
      const parentId = origins.get(parentPath(path)) ?? null;
      const position = counts.get(parentId) ?? 0;
      counts.set(parentId, position + 1);
      placements.push({ documentId, parentId, position });
    };
    const generated = this.session.sequence(paths, (path) =>
      this.session.step(
        this.documents.createDocument({
          spaceId: space.id,
          path: randomUUID() + ".md",
          title: title(path.split("/").at(-1)!),
          locale: space.locale,
          body: emptyRichBody(),
        }),
        ({ document }) => {
          origins.set(path, document.id);
          append(document.id, path);
          return repo.origin(space.id, path, document.id);
        },
      ),
    );
    return this.session.step(generated, () => {
      for (const document of originals.sort(
        (a, b) => a.title.localeCompare(b.title, "en") || a.id.localeCompare(b.id, "en"),
      ))
        append(document.id, document.path);
      return repo.initialize(space.id, placements);
    });
  }

  private reconcileDeletion(spaceId: string) {
    const repo = this.session.repository;
    return this.session.step(repo.rows(spaceId), (rows) => {
      const removed = new Set(rows.filter((row) => row.trashed).map((row) => row.documentId));
      if (!removed.size) return;
      const placements = treePlacements(rows);
      const groups = deletionGroups(placements, removed);
      return this.session.step(repo.version(spaceId), (value) => {
        const version = value!;
        const retired = this.session.sequence(groups, ([root, ids]) => this.retireGroup(spaceId, version, root, ids));
        return this.session.step(retired, () =>
          this.session.step(repo.replace(spaceId, liftRemovedNodes(placements, removed)), () =>
            repo.bump(spaceId, version),
          ),
        );
      });
    });
  }

  private retireGroup(spaceId: string, version: number, root: string, ids: string[]) {
    const repo = this.session.repository;
    const id = randomUUID();
    return this.session.step(repo.retire(spaceId, ids, id), () =>
      repo.recordOperation(
        spaceId,
        "system:navigation-compat",
        id,
        navigationRequest({ kind: "legacy-trash", ids: ids.toSorted(), version }),
        root,
        { id, documentId: root, affectedDocumentIds: ids, treeVersion: version + 1, restoredToRoot: false },
      ),
    );
  }

  private registerNewDocuments(spaceId: string) {
    const repo = this.session.repository;
    return this.session.step(repo.unregistered(spaceId), (documents) => {
      if (!documents.length) return;
      return this.session.step(repo.rows(spaceId), (rows) =>
        this.session.step(repo.origins(spaceId), (origins) =>
          this.registerPlacements(spaceId, treePlacements(rows), documents, origins),
        ),
      );
    });
  }

  private registerPlacements(
    spaceId: string,
    base: DocumentTreePlacement[],
    documents: DocumentRecord[],
    origins: Map<string, string>,
  ) {
    if (base.length + documents.length > DOCUMENT_TREE_LIMITS.documents)
      throw new DocumentError("tooManyDocuments", 409);
    const repo = this.session.repository;
    const known = new Set([...base.map((node) => node.documentId), ...documents.map((document) => document.id)]);
    const counts = new Map<string | null, number>();
    for (const node of base) counts.set(node.parentId, Math.max(counts.get(node.parentId) ?? 0, node.position + 1));
    const additions: DocumentTreePlacement[] = [];
    const planned = this.session.sequence(documents, (document) =>
      this.session.step(repo.tombstone(spaceId, document.id), (previous) => {
        const candidate = previous ? previous.parentId : (origins.get(parentPath(document.path)) ?? null);
        const parentId = candidate && known.has(candidate) ? candidate : null;
        const position = previous?.position ?? counts.get(parentId) ?? 0;
        counts.set(parentId, Math.max(counts.get(parentId) ?? 0, position + 1));
        additions.push({ documentId: document.id, parentId, position });
      }),
    );
    return this.session.step(planned, () => this.commitPlacements(spaceId, base, additions));
  }

  private commitPlacements(
    spaceId: string,
    base: DocumentTreePlacement[],
    additions: DocumentTreePlacement[],
  ): StorageValue<unknown> {
    const repo = this.session.repository;
    const next = reconcilePlacements(base, additions);
    return this.session.step(repo.version(spaceId), (version) =>
      this.session.step(
        this.session.sequence(additions, (node) => repo.insert(spaceId, node)),
        () =>
          this.session.step(repo.replace(spaceId, next), () =>
            this.session.step(repo.forgetTombstones(additions.map((node) => node.documentId)), () =>
              repo.bump(spaceId, version!),
            ),
          ),
      ),
    );
  }
}
