import {
  bindSQLiteSnapshotMigration,
  largeContentMigrationLimits,
  type MigrationTable,
} from "../../database/data-migration.js";
import { versionRegistrySnapshotTables } from "../../packages/versions/snapshot-tables.js";

export const nativeThemesMigrationTables: readonly MigrationTable[] = versionRegistrySnapshotTables("native_theme");
export const migrateNativeThemesSnapshot = bindSQLiteSnapshotMigration({
  module: "templates-native-theme",
  converterVersion: 1,
  limits: largeContentMigrationLimits,
  tables: nativeThemesMigrationTables,
});
