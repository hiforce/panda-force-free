import {
  migrateSQLiteModule,
  mysqlModelMigrationTable,
  validateFrozenSQLiteSchema,
  type MigrationTable,
} from "../../database/data-migration.js";
import { knowledgeMySQLModels } from "../../database/modules/knowledge.js";
/** Explicit frozen v1 column mapping. Task row identities remain stable for pagination across the cutover. */
export const knowledgeMigrationTables: readonly MigrationTable[] = knowledgeMySQLModels
  .filter((model) => model.name !== "panda_force_knowledge_mutex")
  .map((model) => mysqlModelMigrationTable(model, { rowSequenceFromRowId: true }));
export async function migrateKnowledgeSnapshot(
  options: Omit<Parameters<typeof migrateSQLiteModule>[0], "module" | "tables" | "converterVersion">,
) {
  validateFrozenSQLiteSchema(options.snapshotPath, {
    version: 8,
    versionError: "unsupportedKnowledgeSnapshotVersion",
    referenceError: "invalidKnowledgeSnapshotReferences",
  });
  return migrateSQLiteModule({
    ...options,
    module: "knowledge",
    converterVersion: 1,
    tables: knowledgeMigrationTables,
  });
}
