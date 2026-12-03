import type { Database } from "bun:sqlite";
import { sqliteReadQueries } from "../../database/read-queries.js";
import type { PublicationLease, PublicationLeases } from "./leases.js";
import { assertWorkflowContinuing } from "./workflow-cancellations.js";
import { assertWorkflowUnsealed, readWorkflowLineage } from "./workflow-lineage-read.js";
import { workflowResolutions } from "./workflow-resolutions.js";
import { readWorkflowSteps } from "./workflow-step-read.js";
import { WorkflowStepStore, workflowStepRows } from "./workflow-step-store.js";

export class WorkflowSteps extends WorkflowStepStore<"sync"> {
  constructor(db: Database, leases: Pick<PublicationLeases, "guard">, now = Date.now) {
    const reads = sqliteReadQueries(db);
    super(
      "sync",
      workflowStepRows(
        {
          one: <T>(statement: string, values: (string | number | null)[]) => reads.query<T>(statement).get(...values),
          write: (statement, values) => db.query(statement).run(...values),
        },
        "",
      ),
      {
        transaction: (work) => work(),
        read: { transaction: (work) => work() },
        guard: <T>(lease: PublicationLease, work: () => T) => leases.guard(lease, work),
        continuing: (job) => assertWorkflowContinuing(db, job),
        unsealed: (job) => assertWorkflowUnsealed(reads, job),
        list: (job) => readWorkflowSteps(reads, job),
        lineage: (job) => readWorkflowLineage(reads, job),
        resolutions: (job) => workflowResolutions(reads, job),
      },
      now,
    );
  }
}
