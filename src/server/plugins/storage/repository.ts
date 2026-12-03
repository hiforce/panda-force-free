import type { Database } from "bun:sqlite";
import { storageQueries, type StorageBinding, type StorageStatement } from "../../../shared/storage/queries.js";
import type { PluginRegistryStore } from "../ports.js";
import { SqlitePluginExports } from "./exports.js";
import { pluginRegistryRecords } from "./registry-records.js";
import { PluginRegistryWorkflow } from "./registry-workflow.js";

export class SqlitePluginRegistry extends PluginRegistryWorkflow<"sync"> implements PluginRegistryStore {
  constructor(db: Database) {
    const statements = storageQueries(<Row>(sql: string): StorageStatement<Row> =>
      db.query<Row, StorageBinding[]>(sql),
    );
    super("sync", pluginRegistryRecords(statements, "sqlite"), new SqlitePluginExports(db), {
      snapshot: (work) => db.transaction(() => work()).deferred(),
      write: (work) => db.transaction(() => work()).immediate(),
    });
  }
}
