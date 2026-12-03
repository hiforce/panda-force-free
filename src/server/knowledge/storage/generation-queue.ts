import type { Database } from "bun:sqlite";
import type { KnowledgeGenerationJobStore } from "../generation/contracts.js";
import type { KnowledgeTaskStore } from "../tasks/contracts.js";
import { cancelGeneratedTasks, generationLeaseCurrent, scheduleGenerationScope } from "./generation-common.js";
import { GenerationQueueWorkflow } from "./generation-queue-workflow.js";

export class KnowledgeGenerationQueue extends GenerationQueueWorkflow<"sync"> implements KnowledgeGenerationJobStore {
  constructor(db: Database, tasks: Pick<KnowledgeTaskStore, "cancel">) {
    super(
      "sync",
      {
        one: <T>(sql: string, values: (string | number | null)[]) => db.query<T, typeof values>(sql).get(...values),
        all: <T>(sql: string, values: (string | number | null)[]) => db.query<T, typeof values>(sql).all(...values),
        execute: (sql, values) => db.query(sql).run(...values),
        cancel: (owner, project, now, source) => cancelGeneratedTasks(db, tasks, owner, project, now, source),
        leaseCurrent: (lease, now) => generationLeaseCurrent(db, lease, now),
        schedule: (owner, project, floor) => scheduleGenerationScope(db, owner, project, floor),
      },
      { transaction: (work) => db.transaction(work).immediate() },
    );
  }
}
