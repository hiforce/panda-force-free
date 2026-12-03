import { DocumentFolderStorage, folderStorageRows } from "./folder-storage.js";
import { documentKeyHash, type MySQLDocumentSession } from "./mysql-session.js";
import { MySQLDocumentOwnershipRepository } from "./ownership/mysql-repository.js";

export class MySQLDocumentFolderRepository extends DocumentFolderStorage<"async"> {
  constructor(db: MySQLDocumentSession) {
    super(
      "async",
      folderStorageRows(
        {
          all: (sql, values) => db.all(sql, values),
          one: (sql, values) => db.one(sql, values),
          run: (sql, values) => db.run(sql, values),
        },
        { kind: "mysql", pathHash: documentKeyHash },
      ),
      (work) => db.transaction(work),
      (space) => (work) => db.spaceTransaction(space, work),
      (space, id) => new MySQLDocumentOwnershipRepository(db).get(space, id),
    );
  }
}
