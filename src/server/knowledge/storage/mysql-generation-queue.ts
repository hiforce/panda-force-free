import type { AsyncMetadataStore } from "../metadata-ports.js";
import type { KnowledgeTaskStore } from "../tasks/contracts.js";
import type { MySQLMetadataContext } from "./mysql-context.js";
import {
  mysqlCancelGeneratedTasks,
  mysqlGenerationLeaseCurrent,
  mysqlScheduleGenerationScope,
} from "./mysql-generation-common.js";
import { GenerationQueueWorkflow } from "./generation-queue-workflow.js";

export class MySQLKnowledgeGenerationQueue extends GenerationQueueWorkflow<"async"> {
  constructor(db: MySQLMetadataContext, tasks: Pick<AsyncMetadataStore<KnowledgeTaskStore>, "cancel">) {
    super(
      "async",
      {
        one: (sql, values) => db.one(sql, values),
        all: (sql, values) => db.all(sql, values),
        execute: (sql, values) => db.execute(sql, values),
        cancel: (owner, project, now, source) => mysqlCancelGeneratedTasks(db, tasks, owner, project, now, source),
        leaseCurrent: (lease, now) => mysqlGenerationLeaseCurrent(db, lease, now),
        schedule: (owner, project, floor) => mysqlScheduleGenerationScope(db, owner, project, floor),
      },
      { transaction: (work) => db.atomic(async () => work()) },
    );
  }
}
