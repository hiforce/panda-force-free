import type { MySQLSession } from "../../database/mysql-session.js";
import type { MySQLPublicationLeases, PublicationLease } from "./mysql-leases.js";
import { mysqlAssertWorkflowContinuing } from "./mysql-workflow-cancellations.js";
import { mysqlAssertWorkflowUnsealed, mysqlReadWorkflowLineage } from "./mysql-workflow-lineage-read.js";
import { mysqlWorkflowResolutions } from "./mysql-workflow-resolutions.js";
import { mysqlReadWorkflowSteps } from "./mysql-workflow-step-read.js";
import { WorkflowStepStore, workflowStepRows } from "./workflow-step-store.js";

export class MySQLWorkflowSteps extends WorkflowStepStore<"async"> {
  constructor(db: MySQLSession, leases: Pick<MySQLPublicationLeases, "guard">, now = Date.now) {
    super(
      "async",
      workflowStepRows(
        {
          one: (statement, values) => db.one(statement, values),
          write: (statement, values) => db.execute(statement, values),
        },
        "panda_force_",
      ),
      {
        transaction: (work) => db.write(work),
        read: { transaction: (work) => db.read(work) },
        guard: <T>(lease: PublicationLease, work: () => Promise<T>) => leases.guard(lease, work),
        continuing: (job) => mysqlAssertWorkflowContinuing(db, job),
        unsealed: (job) => mysqlAssertWorkflowUnsealed(db, job),
        list: (job) => mysqlReadWorkflowSteps(db, job),
        lineage: (job) => mysqlReadWorkflowLineage(db, job),
        resolutions: (job) => mysqlWorkflowResolutions(db, job),
      },
      now,
    );
  }
}
