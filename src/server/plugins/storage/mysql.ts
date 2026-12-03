import type { SQL } from "bun";
import { MySQLLedger, type AsyncStore } from "../../packages/mysql-ledger.js";
import type { PluginRegistryStore } from "../ports.js";
import { MySQLPluginExports } from "./mysql-exports.js";
import { pluginRegistryRecords } from "./registry-records.js";
import { PluginRegistryWorkflow } from "./registry-workflow.js";

export class MySQLPluginRegistry extends MySQLLedger implements AsyncStore<PluginRegistryStore> {
  readonly asynchronous = true;
  private readonly registry: PluginRegistryWorkflow<"async">;

  constructor(pool: SQL) {
    super(pool, "panda_force_plugins_guard", ["enabled", "active", "revision", "installedAt", "sequence", "createdAt"]);
    this.registry = new PluginRegistryWorkflow(
      "async",
      pluginRegistryRecords({ query: (sql) => this.query(sql) }, "mysql"),
      new MySQLPluginExports(pool),
      {
        snapshot: (work) => this.readSnapshot(async () => work()),
        write: (work) => this.transaction(async () => work()),
      },
    );
  }

  snapshot() {
    return this.registry.snapshot();
  }

  get(...args: Parameters<PluginRegistryStore["get"]>) {
    return this.registry.get(...args);
  }

  install(...args: Parameters<PluginRegistryStore["install"]>) {
    return this.registry.install(...args);
  }

  activate(...args: Parameters<PluginRegistryStore["activate"]>) {
    return this.registry.activate(...args);
  }

  setEnabled(...args: Parameters<PluginRegistryStore["setEnabled"]>) {
    return this.registry.setEnabled(...args);
  }

  setExportEnabled(...args: Parameters<PluginRegistryStore["setExportEnabled"]>) {
    return this.registry.setExportEnabled(...args);
  }

  activateExport(...args: Parameters<PluginRegistryStore["activateExport"]>) {
    return this.registry.activateExport(...args);
  }

  audit(...args: Parameters<PluginRegistryStore["audit"]>) {
    return this.registry.audit(...args);
  }
}
