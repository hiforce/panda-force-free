import type { MigrationTable } from "../../../database/data-migration.js";
import type { ApplicationMigrationUnit } from "./coordinator.js";

/** Startup selects contributors explicitly. The coordinator still owns capture, verification and copy order. */
export interface MigrationUnitContributor<Override extends string> {
  source: string;
  override: Override;
  path: readonly string[];
  initialize(path: string): void | Promise<void>;
  units: readonly Omit<ApplicationMigrationUnit, "source">[];
}

type Copy = ApplicationMigrationUnit["copy"];

export function migrationTargets(tables: readonly Pick<MigrationTable, "target">[]): string[] {
  return tables.map(({ target }) => target);
}

/** Declares a SQLite source with one copy unit. Existing IDs can differ from the source ID. */
export function sqliteMigrationContributor<const Override extends string>({
  source,
  override,
  path,
  initialize,
  module = source,
  unitId = source,
  tables,
  copy,
}: Omit<MigrationUnitContributor<Override>, "units"> & {
  module?: string;
  unitId?: string;
  tables: readonly Pick<MigrationTable, "target">[];
  copy: Copy;
}): MigrationUnitContributor<Override> {
  return {
    source,
    override,
    path,
    initialize,
    units: [{ id: unitId, module, targetTables: migrationTargets(tables), copy }],
  };
}
