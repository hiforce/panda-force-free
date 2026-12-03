import type { SQL } from "bun";
import { join } from "node:path";
import { activateBotDatabase, readBotDatabaseConfig } from "../../../bots/database.js";
import { BotStore } from "../../../bots/store.js";
import { botMigrationTables, migrateBotSnapshot } from "../../../bots/migrate.js";
import {
  databaseConfigurationSummary,
  sameDatabaseMigrationTarget,
  type ApplicationDatabaseConfig,
} from "../../../database/config.js";
import { migrationTargets } from "./contributor.js";
import type { ApplicationMigrationUnit } from "./coordinator.js";
import type { LegacySQLiteSource } from "./frozen-capture.js";
import type { LegacySourceBinding } from "./source-paths.js";

export async function botMigration(
  stateRoot: string,
  env: NodeJS.ProcessEnv,
  target: Extract<ApplicationDatabaseConfig, { driver: "mysql" }>,
) {
  const initial = await readBotDatabaseConfig(stateRoot, env);
  const summary = databaseConfigurationSummary(initial);
  const targetSummary = databaseConfigurationSummary(target);
  function matchesTarget(config: typeof target) {
    return sameDatabaseMigrationTarget(databaseConfigurationSummary(config), targetSummary);
  }
  if (initial.driver === "mysql" && !matchesTarget(initial)) throw Error("botDatabaseTargetMismatch");
  const preservedModules = initial.driver === "mysql" ? ["bots"] : [];
  function sources(bind: LegacySourceBinding): LegacySQLiteSource[] {
    if (initial.driver === "mysql") return [];
    return [
      {
        id: "bots",
        ...bind("bots", join(stateRoot, "data", "bot-tasks.sqlite")),
        initialize: (path) => new BotStore(path).close(),
      },
    ];
  }
  const units: ApplicationMigrationUnit[] =
    initial.driver === "mysql"
      ? []
      : [
          {
            id: "bots",
            module: "bots",
            source: "bots",
            targetTables: migrationTargets(botMigrationTables),
            copy: migrateBotSnapshot,
          },
        ];
  async function preflight() {
    const latest = await readBotDatabaseConfig(stateRoot, env);
    if (latest.driver !== initial.driver || (latest.driver === "mysql" && !matchesTarget(latest)))
      throw Error("botDatabaseTargetMismatch");
  }
  async function verifyPreservedModules(sql: SQL) {
    if (initial.driver !== "mysql") return;
    const current = await readBotDatabaseConfig(stateRoot, env);
    if (current.driver !== "mysql" || !matchesTarget(current)) throw Error("botDatabaseTargetMismatch");
    await activateBotDatabase({ sql, config: current, stateRoot, migrateSQLite: false });
  }
  return { sources, units, preservedModules, summary, preflight, verifyPreservedModules };
}
