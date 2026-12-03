import type { Database } from "bun:sqlite";
import type { CreationTaskRepository } from "./repository.js";
import type { CreationQueue } from "./queue.js";
import { CreationGoalWorkflow } from "./goal-workflow.js";
import { readCreationTask } from "./records.js";
import { sqliteCreationActions } from "./action-receipts.js";

export class SQLiteCreationGoals extends CreationGoalWorkflow<"sync"> {
  constructor(
    db: Database,
    tasks: Pick<CreationTaskRepository, "cancel" | "get" | "assertExecution">,
    queue: Pick<CreationQueue, "retry">,
  ) {
    super(
      "sync",
      { transaction: (work) => db.transaction(work).immediate() },
      {
        task: (owner, id) => tasks.get(owner, id),
        assertTask: (owner, id) => readCreationTask(db, owner, id),
        assertExecution: (execution, now) => tasks.assertExecution(execution, now),
        cancel: (owner, id, now) => tasks.cancel(owner, id, now),
        retry: (owner, id, operationId, now) => queue.retry(owner, id, operationId, now),
        ...sqliteCreationActions(db),
        event: (owner, id) =>
          db
            .query<{ event: string }, [string, string]>("SELECT event FROM creation_goals WHERE owner=? AND id=?")
            .get(owner, id)?.event ?? null,
        save: (owner, id, event) =>
          db
            .query(
              "INSERT INTO creation_goals(id,owner,event) VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET event=excluded.event",
            )
            .run(id, owner, event),
      },
    );
  }
}
