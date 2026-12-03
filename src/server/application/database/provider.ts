import type { ApplicationDatabaseConfig } from "../../database/config.js";
import type { DatabaseRegistry } from "../../database/registry.js";
import { MySQLSchemaConnection } from "../../database/mysql-schema.js";
import { mysqlStartupRetry } from "../../database/connection-policy.js";
import { connectMySQL } from "../../database/provider.js";
import { createApplicationDatabaseRegistry } from "./application-registry.js";

/** All owned domains must be implemented before a caller can open an application-wide MySQL backend. */
export async function openApplicationDatabase(
  config: ApplicationDatabaseConfig,
  registry: DatabaseRegistry = createApplicationDatabaseRegistry(),
) {
  if (config.driver === "sqlite") return { driver: "sqlite" as const, sql: null, close: async () => {} };
  registry.assertCutoverReady("mysql", "sqlite");
  const sql = await connectMySQL(config, mysqlStartupRetry);
  try {
    await registry.upgrade(new MySQLSchemaConnection(sql));
    return { driver: "mysql" as const, sql, close: () => sql.close() };
  } catch (error) {
    await sql.close();
    throw error;
  }
}
