import type { SQL } from "bun";
import { MySQLLedger, type AsyncStore } from "../../packages/mysql-ledger.js";
import type { PortableRegistryStore } from "../portable/ports.js";
import { portableRegistryRecords } from "./registry-records.js";
import { PortableRegistryWorkflow } from "./registry-workflow.js";

export class MySQLPortableTemplates extends MySQLLedger implements AsyncStore<PortableRegistryStore> {
  private readonly registry: PortableRegistryWorkflow<"async">;
  constructor(pool: SQL) {
    super(pool, "panda_force_portable_templates_guard", [
      "revision",
      "enabled",
      "active",
      "installedAt",
      "createdAt",
      "sequence",
      "bytes",
      "count",
    ]);
    this.registry = new PortableRegistryWorkflow(
      "async",
      portableRegistryRecords({ query: (sql) => this.query(sql) }, "mysql"),
      {
        snapshot: (work) => this.readSnapshot(async () => work()),
        operation: (work) => this.readSnapshot(async () => work()),
        write: (work) => this.transaction(async () => work()),
      },
    );
  }
  snapshot() {
    return this.registry.snapshot();
  }
  detail(id: string, version: string) {
    return this.registry.detail(id, version);
  }
  replay(actor: string, operationId: string, request: string) {
    return this.registry.replay(actor, operationId, request);
  }
  operation(actor: string, operationId: string) {
    return this.registry.operation(actor, operationId);
  }
  install(...args: Parameters<PortableRegistryStore["install"]>) {
    return this.registry.install(...args);
  }
  state(...args: Parameters<PortableRegistryStore["state"]>) {
    return this.registry.state(...args);
  }
}
