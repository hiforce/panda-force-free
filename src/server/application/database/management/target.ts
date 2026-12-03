import type { DatabaseIssue, DatabaseOperation, DatabaseTargetSummary } from "../../../../shared/database/contracts.js";
import {
  databaseConfiguration,
  databaseConfigurationSummary,
  sameDatabaseMigrationTarget,
  type ApplicationDatabaseConfig,
} from "../../../database/config.js";
import type { DatabaseRegistry } from "../../../database/registry.js";
import { connectMySQL } from "../../../database/provider.js";
import { MySQLSchemaConnection } from "../../../database/mysql-schema.js";
import { databaseTableOwnership } from "../../../database/table-ownership.js";
import type { DatabaseManagementState, StoredDatabasePlan } from "./state.js";
import type { SQL } from "bun";
import { databaseTargetHash } from "../migration/activation.js";
import { DatabaseManagementError } from "./errors.js";

/** The private connection config must describe the target approved in the plan and acceptance receipt. */
export function migrationConnectionConfig(
  plan: StoredDatabasePlan,
  receipt?: Pick<DatabaseOperation, "source" | "target" | "modules">,
) {
  let config: ApplicationDatabaseConfig;
  try {
    config = databaseConfiguration(plan.config);
  } catch {
    throw new DatabaseManagementError("migrationTargetChanged", 409);
  }
  if (
    config.driver !== "mysql" ||
    !sameDatabaseMigrationTarget(databaseConfigurationSummary(config), plan.public.target) ||
    (receipt !== undefined &&
      (!sameDatabaseMigrationTarget(plan.public.source, receipt.source) ||
        !sameDatabaseMigrationTarget(plan.public.target, receipt.target) ||
        !matchesPreservation(plan.public.modules, receipt.modules)))
  )
    throw new DatabaseManagementError("migrationTargetChanged", 409);
  return config;
}

function matchesPreservation(plan: StoredDatabasePlan["public"]["modules"], receipt: DatabaseOperation["modules"]) {
  const preserved = new Set(plan.filter(({ action }) => action === "preserve").map(({ module }) => module));
  const acknowledged = new Set(receipt.filter(({ stage }) => stage === "preserved").map(({ module }) => module));
  return acknowledged.size === preserved.size && [...acknowledged].every((module) => preserved.has(module));
}

/** Planning uses read-only inventory queries. Schema creation belongs to the fenced migration stage. */
export async function inspectDatabaseTarget(options: {
  config: Extract<ApplicationDatabaseConfig, { driver: "mysql" }>;
  registry: DatabaseRegistry;
  state: DatabaseManagementState;
  bot?: DatabaseTargetSummary;
  sql?: SQL;
  allowedOperationId?: string;
}): Promise<DatabaseIssue[]> {
  const { config, registry, state } = options,
    sql = options.sql ?? (await connectMySQL(config));
  try {
    const installation = await state.installation(false),
      ownership = databaseTableOwnership(registry);
    const present = new Set<string>(
      (await sql`SELECT TABLE_NAME name FROM information_schema.TABLES WHERE TABLE_SCHEMA=DATABASE()`).map(
        (r: { name: string }) => r.name,
      ),
    );
    let botOwned = false;
    if (present.has("panda_force_bot_control")) {
      const value = (await sql`SELECT value FROM panda_force_bot_control WHERE name='installation'`)[0]?.value;
      if (value) {
        let owner;
        try {
          owner = JSON.parse(value);
        } catch {
          return [{ code: "migrationTargetAlreadyOwned" }];
        }
        if (owner?.id !== installation.id) return [{ code: "migrationTargetAlreadyOwned" }];
        const bot = options.bot;
        botOwned = sameDatabaseMigrationTarget(bot, databaseConfigurationSummary(config));
        if (!botOwned) return [{ code: "botDatabaseTargetMismatch" }];
      }
    }
    let sameOperation = false;
    if (present.has("panda_force_database_installation")) {
      const control = (
        await sql`SELECT installationId,operationId,targetHash,state FROM panda_force_database_installation WHERE id=1`
      )[0];
      if (control) {
        sameOperation =
          !!options.allowedOperationId &&
          control.installationId === installation.id &&
          control.operationId === options.allowedOperationId &&
          control.targetHash === databaseTargetHash(config) &&
          ["staging", "active"].includes(control.state);
        if (!sameOperation) return [{ code: "migrationTargetAlreadyOwned" }];
      }
    }
    for (const [table, module] of ownership.owners) {
      if (
        sameOperation ||
        !present.has(table) ||
        module === "data-migrations" ||
        /(?:_mutex|_guard)$/.test(table) ||
        (module === "bots" && botOwned)
      )
        continue;
      if ((await sql.unsafe(`SELECT 1 present FROM \`${table}\` LIMIT 1`)).length)
        return [{ code: "migrationTargetAlreadyOwned", module }];
    }
    const issues = await registry.inspect(new MySQLSchemaConnection(sql));
    return issues
      .filter((i) =>
        ["incompatibleColumn", "incompatibleIndex", "changedMigration", "unsupportedVersion"].includes(i.code),
      )
      .map((i) => ({ code: "databaseSchemaDrift", module: i.module, object: i.object }));
  } finally {
    if (!options.sql) await sql.close();
  }
}
