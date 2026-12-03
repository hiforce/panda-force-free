import {
  migrateSQLiteModule,
  mysqlModelMigrationTable,
  validateFrozenSQLiteSchema,
  type MigrationTable,
} from "../../database/data-migration.js";
import { embeddingMySQLModels } from "../../database/modules/search-embeddings.js";
export const embeddingMigrationTables: readonly MigrationTable[] = embeddingMySQLModels
  .filter((model) => model.name !== "panda_force_embedding_mutex")
  .map((model) => mysqlModelMigrationTable(model));
/** Frozen usage snapshots retain uncertain charges and outstanding leases exactly; no model or cache file is read. */
export async function migrateEmbeddingSnapshot(
  options: Omit<Parameters<typeof migrateSQLiteModule>[0], "module" | "tables" | "converterVersion">,
) {
  validateFrozenSQLiteSchema(options.snapshotPath, {
    version: 1,
    versionError: "unsupportedEmbeddingSnapshotVersion",
  });
  return migrateSQLiteModule({
    ...options,
    module: "search-embeddings",
    converterVersion: 1,
    tables: embeddingMigrationTables,
  });
}
