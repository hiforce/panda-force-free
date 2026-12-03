import { dirname, join } from "node:path";
import { migrateSQLiteModule, mysqlModelMigrationTable, type MigrationTable } from "../../database/data-migration.js";
import { deliveryMySQLModels } from "../../database/modules/delivery.js";
import { DELIVERY_SNAPSHOT_CONVERTER_VERSION, prepareDeliverySnapshot } from "./normalize-snapshot.js";
export const deliveryMigrationTables: readonly MigrationTable[] = deliveryMySQLModels.map((model) =>
  mysqlModelMigrationTable(model, { rowSequenceFromRowId: true }),
);
/** Frozen plans, snapshots, effects and recovery lineage preserve their original digests and uncertain outcomes. No remote action is attempted. */
export async function migrateDeliverySnapshot(
  options: Omit<Parameters<typeof migrateSQLiteModule>[0], "module" | "tables" | "converterVersion"> & {
    normalizedDirectory?: string;
  },
) {
  const frame = await prepareDeliverySnapshot({
    snapshotPath: options.snapshotPath,
    directory: options.normalizedDirectory ?? join(dirname(options.snapshotPath), "delivery-normalized"),
  });
  return migrateSQLiteModule({
    ...options,
    snapshotPath: frame.snapshotPath,
    module: "delivery",
    converterVersion: DELIVERY_SNAPSHOT_CONVERTER_VERSION,
    tables: deliveryMigrationTables,
  });
}
