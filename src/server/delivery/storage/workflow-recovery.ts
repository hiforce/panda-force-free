import type { Database } from "bun:sqlite";
import type { WorkflowRecord } from "../../../shared/delivery/workflow.js";
import { sqliteReadQueries } from "../../database/read-queries.js";
import { assertWorkflowUnsealed } from "./workflow-lineage-read.js";
import { WorkflowRecoveryOperations } from "./workflow-recovery-operations.js";
import { workflowResolutions } from "./workflow-resolutions.js";

export class WorkflowRecovery extends WorkflowRecoveryOperations<"sync"> {
  constructor(db: Database, owned: (owner: string, id: string) => WorkflowRecord, now = Date.now) {
    const read = sqliteReadQueries(db);
    super(
      "sync",
      "sqlite",
      {
        owned,
        assertUnsealed: (id) => assertWorkflowUnsealed(read, id),
        resolutions: (id) => workflowResolutions(read, id),
        one: <T>(sql: string, ...values: (string | number | null)[]) =>
          db.query<T, (string | number | null)[]>(sql).get(...values),
        all: <T>(sql: string, ...values: (string | number | null)[]) =>
          db.query<T, (string | number | null)[]>(sql).all(...values),
        run: (sql, ...values) => db.query(sql).run(...values),
      },
      {
        read: { transaction: (work) => work() },
        write: { transaction: (work) => db.transaction(work).immediate() },
      },
      now,
    );
  }
}
