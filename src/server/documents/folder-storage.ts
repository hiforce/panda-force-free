import { randomUUID } from "node:crypto";
import type { DocumentFolder, DocumentRecord } from "../../shared/documents/contracts.js";
import type { DocumentOwnershipRecord } from "../../shared/documents/ownership.js";
import {
  StorageSession,
  type StorageMode,
  type StorageTransaction,
  type StorageValue,
} from "../../shared/storage/session.js";
import { DocumentError } from "./errors.js";
import { assertOwnershipVisible } from "./ownership/record.js";
import { mysqlOwnershipVisible, sqliteOwnershipVisible } from "./ownership/sql-policy.js";
import {
  folderAncestorsToEnsure,
  folderParent,
  nestedFolder,
  relocateFolderDocuments,
  relocateFolders,
  requireFolderVersion,
} from "./folder-paths.js";

type Binding = string | number;
type Location = { id: string; path: string };
type Revision = { revision: number };
interface FolderQueries {
  all<R>(sql: string, values: Binding[]): StorageValue<R[]>;
  one<R>(sql: string, values: Binding[]): StorageValue<R | null>;
  run(sql: string, values: Binding[]): StorageValue<unknown>;
}
type FolderDialect = { kind: "sqlite" } | { kind: "mysql"; pathHash(path: string): string };

/** SQL structure and visibility predicates are fixed by the trusted database adapter. */
export function folderStorageRows(db: FolderQueries, dialect: FolderDialect) {
  const prefix = dialect.kind === "mysql" ? "panda_force_" : "";
  const folders = prefix + "document_folders";
  const documents = prefix + "documents";
  const trash = prefix + "document_trash";
  const folderInsert =
    dialect.kind === "mysql"
      ? `INSERT INTO ${folders}(id,spaceId,path,version,createdAt,updatedAt,pathHash) VALUES (?,?,?,1,?,?,?) ON DUPLICATE KEY UPDATE spaceId=spaceId`
      : `INSERT INTO ${folders} VALUES (?,?,?,1,?,?) ON CONFLICT(spaceId,path) DO NOTHING`;
  const trashInsert =
    dialect.kind === "mysql"
      ? `INSERT INTO ${trash} VALUES (?,?) ON DUPLICATE KEY UPDATE documentId=documentId`
      : `INSERT INTO ${trash} VALUES (?,?) ON CONFLICT(documentId) DO NOTHING`;
  const pathColumns = dialect.kind === "mysql" ? "path=?,pathHash=?" : "path=?";
  const pathValues = (path: string) => (dialect.kind === "mysql" ? [path, dialect.pathHash(path)] : [path]);
  const visible =
    dialect.kind === "mysql" ? mysqlOwnershipVisible("panda_force_documents") : sqliteOwnershipVisible("documents");
  const visibleAlias = dialect.kind === "mysql" ? mysqlOwnershipVisible("d") : sqliteOwnershipVisible("d");
  return {
    folders: (space: string) =>
      db.all<DocumentFolder>(`SELECT * FROM ${folders} WHERE spaceId=? ORDER BY path`, [space]),
    folder: (space: string, path: string) =>
      db.one<DocumentFolder>(`SELECT * FROM ${folders} WHERE spaceId=? AND path=?`, [space, path]),
    insert: (space: string, path: string, now: number) =>
      db.run(folderInsert, [
        randomUUID(),
        space,
        path,
        now,
        now,
        ...(dialect.kind === "mysql" ? [dialect.pathHash(path)] : []),
      ]),
    locations: (space: string) => db.all<Location>(`SELECT id,path FROM ${documents} WHERE spaceId=?`, [space]),
    moveFolder: ({ id, path }: Location) =>
      db.run(`UPDATE ${folders} SET ${pathColumns},version=version+1,updatedAt=? WHERE id=?`, [
        ...pathValues(path),
        Date.now(),
        id,
      ]),
    document: (id: string) => db.one<DocumentRecord>(`SELECT * FROM ${documents} WHERE id=?`, [id]),
    revision: (id: string) => db.one<Revision>(`SELECT revision FROM ${documents} WHERE id=?`, [id]),
    occupied: (space: string, path: string, id: string) =>
      db.one<{ id: string }>(`SELECT id FROM ${documents} WHERE spaceId=? AND lower(path)=lower(?) AND id<>?`, [
        space,
        path,
        id,
      ]),
    moveDocument: ({ id, path }: Location) =>
      db.run(`UPDATE ${documents} SET ${pathColumns},updatedAt=? WHERE id=?`, [...pathValues(path), Date.now(), id]),
    trash: (id: string) => db.run(trashInsert, [id, Date.now()]),
    clearTrash: (id: string) => db.run(`DELETE FROM ${trash} WHERE documentId=?`, [id]),
    trashList: (space: string) =>
      db.all<DocumentRecord>(
        `SELECT d.* FROM ${documents} d JOIN ${trash} t ON t.documentId=d.id WHERE d.spaceId=? AND ${visibleAlias} ORDER BY t.deletedAt DESC LIMIT 200`,
        [space],
      ),
    visibleDocuments: (space: string) =>
      db.all<DocumentRecord>(`SELECT * FROM ${documents} WHERE spaceId=? AND ${visible}`, [space]),
    deleteFolder: (id: string) => db.run(`DELETE FROM ${folders} WHERE id=?`, [id]),
  };
}

function requireRevision<T extends Revision>(record: T | null, expected: number): T {
  if (!record) throw new DocumentError("notFound", 404);
  if (record.revision !== expected) throw new DocumentError("conflict", 409);
  return record;
}

/** Logical folder mutations share ordered validation while using each adapter's native transaction and lock. */
export class DocumentFolderStorage<M extends StorageMode> {
  private readonly writes: StorageSession<M>;
  constructor(
    private readonly mode: M,
    private readonly rows: ReturnType<typeof folderStorageRows>,
    transaction: StorageTransaction<M>["transaction"],
    private readonly transactionFor: (spaceId: string) => StorageTransaction<M>["transaction"],
    private readonly ownership: (spaceId: string, documentId: string) => StorageValue<DocumentOwnershipRecord | null>,
  ) {
    this.writes = new StorageSession(mode, { transaction }, "document folder");
  }
  private space(spaceId: string) {
    return new StorageSession(this.mode, { transaction: this.transactionFor(spaceId) }, "document folder");
  }
  list(spaceId: string) {
    return this.writes.run(() => this.rows.folders(spaceId));
  }
  create(spaceId: string, path: string) {
    return this.space(spaceId).transaction(() =>
      this.writes.step(this.list(spaceId), (folders) => {
        const paths = folderAncestorsToEnsure(folders, path);
        const now = Date.now();
        return this.writes.step(
          this.writes.sequence(paths, (current) => this.rows.insert(spaceId, current, now)),
          () => this.writes.step(this.rows.folder(spaceId, path), (folder) => folder!),
        );
      }),
    );
  }
  private ensureParent(spaceId: string, path: string) {
    const parent = folderParent(path);
    return parent ? this.create(spaceId, parent) : undefined;
  }
  move(spaceId: string, path: string, next: string, version: number) {
    return this.space(spaceId).transaction(() =>
      this.writes.step(this.list(spaceId), (folders) => {
        const current = requireFolderVersion(folders, path, version);
        if (path === next) return current;
        const moving = relocateFolders(folders, path, next);
        return this.writes.step(this.rows.locations(spaceId), (documents) =>
          this.relocate(spaceId, current.id, next, moving, relocateFolderDocuments(documents, path, next)),
        );
      }),
    );
  }
  private relocate(spaceId: string, id: string, path: string, folders: Location[], documents: Location[]) {
    return this.writes.step(this.writes.sequence(folders, this.rows.moveFolder), () =>
      this.writes.step(this.writes.sequence(documents, this.rows.moveDocument), () =>
        this.writes.step(this.ensureParent(spaceId, path), () =>
          this.writes.step(this.list(spaceId), (items) => items.find((item) => item.id === id)!),
        ),
      ),
    );
  }
  moveDocument(documentId: string, path: string, expected: number) {
    return this.writes.transaction(() =>
      this.writes.step(this.rows.document(documentId), (row) => {
        const document = requireRevision(row, expected);
        return this.writes.step(this.rows.occupied(document.spaceId, path, documentId), (conflict) => {
          if (conflict) throw new DocumentError("duplicate", 409);
          return this.writes.step(this.ensureParent(document.spaceId, path), () =>
            this.writes.step(this.rows.moveDocument({ id: documentId, path }), () => undefined),
          );
        });
      }),
    );
  }
  trash(documentId: string, expected: number) {
    return this.writes.transaction(() => this.markTrashed(documentId, expected));
  }
  private markTrashed(documentId: string, expected: number) {
    return this.writes.step(this.rows.revision(documentId), (row) => {
      requireRevision(row, expected);
      return this.writes.step(this.rows.trash(documentId), () => undefined);
    });
  }
  restore(document: DocumentRecord) {
    return this.writes.transaction(() =>
      this.writes.step(this.ownership(document.spaceId, document.id), (ownership) => {
        assertOwnershipVisible(ownership);
        return this.writes.step(this.rows.clearTrash(document.id), () =>
          this.writes.step(this.ensureParent(document.spaceId, document.path), () => undefined),
        );
      }),
    );
  }
  trashList(spaceId: string) {
    return this.writes.run(() => this.rows.trashList(spaceId));
  }
  remove(spaceId: string, path: string, expected: number) {
    return this.space(spaceId).transaction(() =>
      this.writes.step(this.list(spaceId), (folders) => {
        requireFolderVersion(folders, path, expected);
        return this.writes.step(this.rows.visibleDocuments(spaceId), (records) => {
          const documents = records.filter((document) => document.path.startsWith(path + "/"));
          return this.writes.step(
            this.writes.sequence(documents, ({ id, revision }) => this.markTrashed(id, revision)),
            () =>
              this.writes.step(
                this.writes.sequence(
                  folders.filter((folder) => nestedFolder(folder.path, path)),
                  ({ id }) => this.rows.deleteFolder(id),
                ),
                () => ({ documents: documents.length }),
              ),
          );
        });
      }),
    );
  }
}
