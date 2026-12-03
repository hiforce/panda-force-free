import type { WorkflowRecord } from "../../../shared/delivery/workflow.js";
import type { StorageValue } from "../../../shared/storage/session.js";
import type { MySQLSession } from "../../database/mysql-session.js";
import { mysqlWorkflowSuccessor } from "./mysql-workflow-lineage-read.js";
import { WorkflowLineageWriter, type WorkflowSuccessorInput } from "./workflow-lineage-write.js";

/** Keeps lineage writes within the existing publication mutex and native MySQL transaction. */
export class MySQLWorkflowLineageRepository extends WorkflowLineageWriter<"async"> {
  constructor(
    db: MySQLSession,
    owned: (owner: string, id: string) => StorageValue<WorkflowRecord>,
    prepare: (owner: string, identity: string, input: WorkflowSuccessorInput) => StorageValue<WorkflowRecord>,
    now = Date.now,
  ) {
    super(
      "async",
      {
        transaction: (work) => db.write(work),
        one: (sql, values) => db.one(sql, values),
        write: (sql, values) => db.execute(sql, values),
        owned,
        successor: (id) => mysqlWorkflowSuccessor(db, id),
        prepare,
      },
      "panda_force_",
      now,
    );
  }
}
