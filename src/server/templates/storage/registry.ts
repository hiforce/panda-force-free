import type { Database } from "bun:sqlite";
import { storageQueries, type StorageBinding, type StorageStatement } from "../../../shared/storage/queries.js";
import type { PortableRegistryStore } from "../portable/ports.js";
import { portableRegistryRecords } from "./registry-records.js";
import { PortableRegistryWorkflow } from "./registry-workflow.js";

export class SqlitePortableTemplates extends PortableRegistryWorkflow<"sync"> implements PortableRegistryStore {
  constructor(db: Database) {
    const statements = storageQueries(<Row>(sql: string): StorageStatement<Row> =>
      db.query<Row, StorageBinding[]>(sql),
    );
    super("sync", portableRegistryRecords(statements, "sqlite"), {
      snapshot: (work) => db.transaction(() => work()).deferred(),
      operation: (work) => work(),
      write: (work) => db.transaction(() => work()).immediate(),
    });
  }
}
