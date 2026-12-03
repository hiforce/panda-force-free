import type { Database } from "bun:sqlite";
import { DocumentFolderStorage, folderStorageRows } from "./folder-storage.js";
import { DocumentOwnershipRepository } from "./ownership/repository.js";

export class DocumentFolderRepository extends DocumentFolderStorage<"sync"> {
  constructor(db: Database) {
    const write = <T>(work: () => T) => db.transaction(work).immediate();
    super(
      "sync",
      folderStorageRows(
        {
          all: <R>(sql: string, values: (string | number)[]) => db.query<R, typeof values>(sql).all(...values),
          one: <R>(sql: string, values: (string | number)[]) => db.query<R, typeof values>(sql).get(...values),
          run: (sql, values) => db.query(sql).run(...values),
        },
        { kind: "sqlite" },
      ),
      write,
      () => write,
      (space, id) => new DocumentOwnershipRepository(db).get(space, id),
    );
  }
}
