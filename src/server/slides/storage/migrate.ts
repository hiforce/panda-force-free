import {
  bindSQLiteSnapshotMigration,
  largeContentMigrationLimits,
  type MigrationTable,
} from "../../database/data-migration.js";
import { versionRegistrySnapshotTables } from "../../packages/versions/snapshot-tables.js";

export const nativeSlidesMigrationTables: readonly MigrationTable[] = versionRegistrySnapshotTables("native_slides");
export const migrateNativeSlidesSnapshot = bindSQLiteSnapshotMigration({
  module: "templates-native-slides",
  converterVersion: 1,
  limits: largeContentMigrationLimits,
  tables: nativeSlidesMigrationTables,
});
