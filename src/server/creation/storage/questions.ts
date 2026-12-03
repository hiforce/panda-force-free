import type { Database } from "bun:sqlite";
import type { CreationQuestionRecord } from "../questions/contracts.js";
import { CREATION_QUESTION_LIMIT, CreationQuestionsWorkflow } from "./question-workflow.js";
import { readCreationTask } from "./records.js";
import type { CreationTaskRepository } from "./repository.js";

export class CreationQuestionRepository extends CreationQuestionsWorkflow<"sync"> {
  constructor(db: Database, tasks: Pick<CreationTaskRepository, "get" | "assertExecution">) {
    super(
      "sync",
      { read: { transaction: (work) => work() }, write: { transaction: (work) => db.transaction(work).immediate() } },
      {
        task: (owner, id) => tasks.get(owner, id),
        row: (owner, id) => readCreationTask(db, owner, id),
        assertExecution: (scope, now) => tasks.assertExecution(scope, now),
        byId: (id) => db.query<CreationQuestionRecord, [string]>("SELECT * FROM creation_questions WHERE id=?").get(id),
        owned: (owner, id) =>
          db
            .query<CreationQuestionRecord, [string, string]>("SELECT * FROM creation_questions WHERE owner=? AND id=?")
            .get(owner, id),
        pending: (owner, taskId) =>
          db
            .query<CreationQuestionRecord, [string, string]>(
              "SELECT * FROM creation_questions WHERE owner=? AND taskId=? AND state='pending'",
            )
            .get(owner, taskId),
        answered: (owner, taskId) =>
          db
            .query<CreationQuestionRecord, [string, string, number]>(
              "SELECT * FROM creation_questions WHERE owner=? AND taskId=? AND state='answered' ORDER BY createdAt,id LIMIT ?",
            )
            .all(owner, taskId, CREATION_QUESTION_LIMIT),
        insert: (scope, id, digest, now) =>
          db
            .query(
              "INSERT INTO creation_questions(id,taskId,owner,generation,questionDigest,state,createdAt) VALUES(?,?,?,?,?,'pending',?)",
            )
            .run(id, scope.taskId, scope.owner, scope.generation, digest, now),
        answer: (id, digest, now) =>
          db
            .query(
              "UPDATE creation_questions SET state='answered',answerDigest=?,answeredAt=? WHERE id=? AND state='pending'",
            )
            .run(digest, now, id),
        restoreBudget: (id) => db.query("UPDATE creation_tasks SET budget=MAX(1,budget) WHERE id=?").run(id),
      },
    );
  }
}
