import type { WorkflowRecord } from "../../../shared/delivery/workflow.js";
import type { MySQLSession } from "../../database/mysql-session.js";
import { mysqlAssertWorkflowUnsealed } from "./mysql-workflow-lineage-read.js";
import { mysqlWorkflowResolutions } from "./mysql-workflow-resolutions.js";
import { WorkflowRecoveryOperations } from "./workflow-recovery-operations.js";

export class MySQLWorkflowRecovery extends WorkflowRecoveryOperations<"async"> {
  constructor(
    db: MySQLSession,
    owned: (owner: string, id: string) => WorkflowRecord | Promise<WorkflowRecord>,
    now = Date.now,
  ) {
    super(
      "async",
      "mysql",
      {
        owned,
        assertUnsealed: (id) => mysqlAssertWorkflowUnsealed(db, id),
        resolutions: (id) => mysqlWorkflowResolutions(db, id),
        one: <T>(sql: string, ...values: (string | number | null)[]) => db.one<T>(sql, values),
        all: <T>(sql: string, ...values: (string | number | null)[]) => db.all<T>(sql, values),
        run: (sql, ...values) => db.execute(sql, values),
      },
      {
        read: { transaction: (work) => db.read(work) },
        write: { transaction: (work) => db.write(work) },
      },
      now,
    );
  }
}
