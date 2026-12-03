import type { SQL } from "bun";
import { MySQLLedger, type AsyncStore, type MySQLLedgerTransaction } from "../packages/mysql-ledger.js";
import type { SiteBuild } from "../../shared/builds/jobs.js";
import type { ResourceInputLedger } from "./resource-input-port.js";
import {
  ProjectResourceWorkflow,
  type ProjectResourceRecords,
  type ProjectResourceWorkflowPorts,
} from "./project-resource-workflow.js";

export type { ProjectResourceRecords } from "./project-resource-workflow.js";

class MySQLProjectResourceRows extends MySQLLedger {
  constructor(pool: SQL, documentTransaction?: MySQLLedgerTransaction) {
    super(pool, "panda_force_site_builds_guard", ["ready", "reservedBytes", "used", "owned"], documentTransaction);
  }

  ports(records: AsyncStore<ProjectResourceRecords>): ProjectResourceWorkflowPorts<"async"> {
    const writes = { transaction: <T>(work: () => T | Promise<T>) => this.transaction(async () => work()) };
    return {
      mode: "async",
      dialect: "mysql",
      records,
      rows: {
        get: <T>(statement: string, ...values: (string | number)[]) =>
          this.query<T, (string | number)[]>(statement).get(...values),
        all: <T>(statement: string) => this.query<T, []>(statement).all(),
        run: (statement, ...values) => this.query(statement).run(...values),
      },
      transactions: {
        read: { transaction: (work) => this.readSnapshot(async () => work()) },
        update: writes,
        write: writes,
      },
    };
  }
}

export class MySQLProjectResourceRepository
  extends ProjectResourceWorkflow<"async">
  implements AsyncStore<ResourceInputLedger<SiteBuild>>
{
  constructor(pool: SQL, records: AsyncStore<ProjectResourceRecords>, documentTransaction?: MySQLLedgerTransaction) {
    super(new MySQLProjectResourceRows(pool, documentTransaction).ports(records));
  }
}
