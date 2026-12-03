import type { Database } from "bun:sqlite";
import type { WorkflowRecord } from "../../../shared/delivery/workflow.js";
import { sqliteReadQueries } from "../../database/read-queries.js";
import { workflowSuccessor } from "./workflow-lineage-read.js";
import { WorkflowLineageWriter, type WorkflowSuccessorInput } from "./workflow-lineage-write.js";

/** Keeps lineage writes inside one immediate SQLite transaction. */
export class WorkflowLineageRepository extends WorkflowLineageWriter<"sync"> {
  constructor(
    db: Database,
    owned: (owner: string, id: string) => WorkflowRecord,
    prepare: (owner: string, identity: string, input: WorkflowSuccessorInput) => WorkflowRecord,
    now = Date.now,
  ) {
    const reads = sqliteReadQueries(db);
    super(
      "sync",
      {
        transaction: (work) => db.transaction(work).immediate(),
        one: <T>(sql: string, values: readonly (string | number)[]) =>
          db.query<T, (string | number)[]>(sql).get(...values),
        write: (sql, values) => db.query(sql).run(...values),
        owned,
        successor: (id) => workflowSuccessor(reads, id),
        prepare,
      },
      "",
      now,
    );
  }
}
