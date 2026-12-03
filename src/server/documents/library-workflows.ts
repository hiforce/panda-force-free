import { randomUUID } from "node:crypto";
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import type {
  DocumentDetail,
  DocumentFolder,
  DocumentRecord,
  DocumentSpace,
} from "../../shared/documents/contracts.js";
import { emptyRichBody } from "../../shared/documents/rich-body.js";
import { StorageEvaluation, type StorageMode, type StorageResult } from "../../shared/storage/session.js";
import { DocumentError } from "./errors.js";
import { persistManagedSpace } from "./managed-space-root.js";
import { documentPath, expectedVersion, localeText, text } from "./validation.js";

type StorageMethods<M extends StorageMode, T> = {
  [K in keyof T]: T[K] extends (...args: infer P) => infer R ? (...args: P) => StorageResult<M, R> : never;
};
type LibraryRecords<M extends StorageMode> = StorageMethods<
  M,
  {
    library(projectId: string): DocumentSpace | null;
    ensure(projectId: string, locale: string, id: string, root: string): DocumentSpace;
  }
> & {
  confirmMissing?(spaceId: string): Promise<boolean>;
};
type LibraryDocuments<M extends StorageMode> = StorageMethods<
  M,
  {
    listSpaces(projectId: string): unknown;
    createDocument(input: Record<string, unknown>): DocumentDetail;
    detail(id: string): DocumentDetail;
  }
> & {
  documents: StorageMethods<
    M,
    {
      get(id: string): DocumentDetail;
      isTrashed(id: string): boolean;
    }
  >;
};
type LibraryFolders<M extends StorageMode> = StorageMethods<
  M,
  {
    list(space: string): DocumentFolder[];
    create(space: string, path: string): DocumentFolder;
    move(space: string, path: string, next: string, version: number): DocumentFolder;
    remove(space: string, path: string, version: number): { documents: number };
    moveDocument(id: string, path: string, revision: number): unknown;
    trash(id: string, revision: number): unknown;
    restore(document: DocumentRecord): unknown;
    trashList(space: string): DocumentRecord[];
  }
>;

export function folderPath(value: unknown, root = false) {
  if (root && value === "") return "";
  const path = text(value, 480);
  if (path.split("/").length > 16) throw new DocumentError("invalidInput");
  documentPath(path + "/__folder__.md");
  return path;
}

/** Owns project authorization, library paths and cleanup. Persistence adapters retain their native transactions. */
export class ProjectLibraryWorkflows<M extends StorageMode> {
  private readonly flow: StorageEvaluation<M>;

  constructor(
    private readonly mode: M,
    private readonly repository: LibraryRecords<M>,
    private readonly documents: LibraryDocuments<M>,
    private readonly managedRoot: string,
    private readonly folders: LibraryFolders<M>,
  ) {
    this.flow = new StorageEvaluation(mode, "project document library");
  }
  get(projectId: string) {
    return this.flow.run(() =>
      this.flow.step(this.documents.listSpaces(text(projectId, 128)), () => this.repository.library(projectId)),
    );
  }
  overview(projectId: string) {
    return this.flow.run(() =>
      this.flow.step(this.get(projectId), (library) =>
        this.flow.step(library ? this.folders.list(library.id) : [], (folders) => ({ library, folders })),
      ),
    );
  }
  create(projectId: string, value: Record<string, unknown>) {
    return this.flow.run(() => {
      const folder = folderPath(value.folder ?? "", true),
        title = text(value.title, 200),
        locale = localeText(value.locale);
      return this.flow.step(this.ensure(projectId, locale), (library) =>
        this.flow.step(folder ? this.folders.create(library.id, folder) : undefined, () =>
          this.documents.createDocument({
            spaceId: library.id,
            path: (folder ? folder + "/" : "") + randomUUID() + ".md",
            title,
            locale,
            body: emptyRichBody(),
          }),
        ),
      );
    });
  }
  createFolder(projectId: string, value: unknown) {
    return this.flow.run(() => {
      const path = folderPath(value);
      return this.flow.step(this.ensure(projectId, "en"), (library) => this.folders.create(library.id, path));
    });
  }
  moveFolder(projectId: string, value: Record<string, unknown>) {
    return this.flow.run(() =>
      this.flow.step(this.requiredLibrary(projectId), ({ id }) =>
        this.folders.move(id, folderPath(value.path), folderPath(value.next), expectedVersion(value.version)),
      ),
    );
  }
  removeFolder(projectId: string, value: Record<string, unknown>) {
    return this.flow.run(() =>
      this.flow.step(this.requiredLibrary(projectId), ({ id }) =>
        this.folders.remove(id, folderPath(value.path), expectedVersion(value.version)),
      ),
    );
  }
  private requiredLibrary(projectId: string) {
    return this.flow.step(this.get(projectId), (library) => {
      if (!library) throw new DocumentError("notFound", 404);
      return library;
    });
  }
  private owned(projectId: string, id: unknown) {
    return this.flow.step(this.requiredLibrary(projectId), (library) =>
      this.flow.step(this.documents.documents.get(text(id, 128)), ({ document }) => {
        if (document.spaceId !== library.id) throw new DocumentError("notFound", 404);
        return document;
      }),
    );
  }
  moveDocument(projectId: string, value: Record<string, unknown>) {
    return this.flow.run(() =>
      this.flow.step(this.owned(projectId, value.id), (document) => {
        const folder = folderPath(value.folder ?? "", true);
        return this.flow.step(this.documents.documents.isTrashed(document.id), (trashed) => {
          if (trashed) throw new DocumentError("notFound", 404);
          const path = (folder ? folder + "/" : "") + document.path.split("/").at(-1)!;
          return this.flow.step(this.folders.moveDocument(document.id, path, expectedVersion(value.revision)), () =>
            this.documents.detail(document.id),
          );
        });
      }),
    );
  }
  trash(projectId: string, value: Record<string, unknown>) {
    return this.flow.run(() =>
      this.flow.step(this.owned(projectId, value.id), ({ id }) =>
        this.flow.step(this.folders.trash(id, expectedVersion(value.revision)), () => undefined),
      ),
    );
  }
  restore(projectId: string, id: unknown) {
    return this.flow.run(() =>
      this.flow.step(this.owned(projectId, id), (document) =>
        this.flow.step(this.folders.restore(document), () => this.documents.detail(document.id)),
      ),
    );
  }
  trashList(projectId: string) {
    return this.flow.run(() =>
      this.flow.step(this.get(projectId), (library) => (library ? this.folders.trashList(library.id) : [])),
    );
  }
  ensure(projectId: string, locale: string) {
    return this.flow.run(() =>
      this.flow.step(this.get(projectId), (existing) => {
        if (existing) return existing;
        const language = localeText(locale),
          id = randomUUID(),
          root = join(this.managedRoot, id);
        const source = join(root, "source");
        mkdirSync(source, { recursive: true, mode: 0o700 });
        return persistManagedSpace(
          root,
          () =>
            this.flow.step(this.repository.ensure(projectId, language, id, source), (library) => {
              if (library.id !== id) rmSync(root, { recursive: true, force: true });
              return library;
            }),
          this.mode === "async" ? async () => (await this.repository.confirmMissing?.(id)) ?? false : undefined,
        );
      }),
    );
  }
}
