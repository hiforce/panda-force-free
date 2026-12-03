import { openCliCredentialStore } from "../../../cli/auth/sqlite.js";
import { cliMigrationTables, migrateCliSnapshot } from "../../../cli/auth/migrate.js";
import { GadgetStore } from "../../../gadget/store.js";
import { gadgetMigrationTables, migrateGadgetSnapshot } from "../../../gadget/migrate.js";
import { SQLiteHarnessMetadata } from "../../../harness/storage/sqlite.js";
import { harnessMigrationTables, migrateHarnessSnapshot } from "../../../harness/storage/migrate.js";
import { sqliteMigrationContributor } from "./contributor.js";

export const harnessMigration = sqliteMigrationContributor({
  source: "harness",
  override: "harness",
  path: ["data", "harness.sqlite"],
  initialize: (path) => new SQLiteHarnessMetadata(path).close(),
  tables: harnessMigrationTables,
  copy: migrateHarnessSnapshot,
});

export const gadgetMigration = sqliteMigrationContributor({
  source: "gadgets",
  override: "gadgets",
  path: ["data", "gadgets.sqlite"],
  initialize: (path) => new GadgetStore(path).close(),
  tables: gadgetMigrationTables,
  copy: migrateGadgetSnapshot,
});

export const cliMigration = sqliteMigrationContributor({
  source: "cli-auth",
  override: "cliAuth",
  path: ["data", "cli-auth.sqlite"],
  initialize: (path) => openCliCredentialStore(path).close(),
  tables: cliMigrationTables,
  copy: migrateCliSnapshot,
});
