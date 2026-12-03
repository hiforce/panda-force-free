import {
  migrateSQLiteModule,
  mysqlModelMigrationTable,
  validateFrozenSQLiteSchema,
  type MigrationTable,
} from "../../database/data-migration.js";
import { searchMySQLModels } from "../../database/modules/search.js";
/** Copies relational metadata only; descriptors and secrets remain byte-exact and no provider is contacted. */
export const searchMigrationTables: readonly MigrationTable[] = searchMySQLModels
  .filter((model) => model.name !== "panda_force_search_mutex")
  .map((model) => mysqlModelMigrationTable(model));
export async function migrateSearchSnapshot(
  options: Omit<Parameters<typeof migrateSQLiteModule>[0], "module" | "tables" | "converterVersion">,
) {
  validateFrozenSQLiteSchema(options.snapshotPath, {
    version: 6,
    versionError: "unsupportedSearchSnapshotVersion",
    referenceError: "invalidSearchSnapshotReferences",
  });
  return migrateSQLiteModule({ ...options, module: "search", converterVersion: 1, tables: searchMigrationTables });
}
