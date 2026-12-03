import type { MySQLCreationContext } from "./mysql-context.js";
import type { MySQLCreationLeases } from "./mysql-leases.js";
import { mysqlCreationQuestionRow } from "./mysql-rows.js";
import type { MySQLCreationTasks } from "./mysql-tasks.js";
import { CREATION_QUESTION_LIMIT, CreationQuestionsWorkflow } from "./question-workflow.js";

/** Question reads borrow the consistent snapshot and mutations use the namespace transaction. */
export class MySQLCreationQuestions extends CreationQuestionsWorkflow<"async"> {
  constructor(context: MySQLCreationContext, tasks: MySQLCreationTasks, leases: MySQLCreationLeases) {
    super(
      "async",
      {
        read: { transaction: (work) => context.read(async () => work()) },
        write: { transaction: (work) => context.transaction(async () => work()) },
      },
      {
        task: (owner, id) => tasks.get(owner, id),
        row: (owner, id) => tasks.row(owner, id),
        assertExecution: (scope, now) => leases.assertExecution(scope, now),
        byId: async (id) => {
          const [row] =
            await context.sql`SELECT * FROM panda_force_creation_questions WHERE namespace=${context.namespace} AND id=${id}`;
          return row ? mysqlCreationQuestionRow(row) : null;
        },
        owned: async (owner, id) => {
          const [row] =
            await context.sql`SELECT * FROM panda_force_creation_questions WHERE namespace=${context.namespace} AND owner=${owner} AND id=${id}`;
          return row ? mysqlCreationQuestionRow(row) : null;
        },
        pending: async (owner, taskId) => {
          const [row] =
            await context.sql`SELECT * FROM panda_force_creation_questions WHERE namespace=${context.namespace} AND owner=${owner} AND taskId=${taskId} AND state='pending'`;
          return row ? mysqlCreationQuestionRow(row) : null;
        },
        answered: async (owner, taskId) =>
          (
            await context.sql`SELECT * FROM panda_force_creation_questions WHERE namespace=${context.namespace} AND owner=${owner} AND taskId=${taskId} AND state='answered' ORDER BY createdAt,id LIMIT ${CREATION_QUESTION_LIMIT}`
          ).map((row: Record<string, unknown>) => mysqlCreationQuestionRow(row)),
        insert: (scope, id, digest, now) =>
          context.sql`INSERT INTO panda_force_creation_questions(namespace,id,taskId,owner,generation,questionDigest,state,createdAt,pendingTaskId) VALUES(${context.namespace},${id},${scope.taskId},${scope.owner},${scope.generation},${digest},'pending',${now},${scope.taskId})`,
        answer: (id, digest, now) =>
          context.sql`UPDATE panda_force_creation_questions SET state='answered',answerDigest=${digest},answeredAt=${now},pendingTaskId=NULL WHERE namespace=${context.namespace} AND id=${id} AND state='pending'`,
        restoreBudget: (id) =>
          context.sql`UPDATE panda_force_creation_tasks SET budget=GREATEST(1,budget) WHERE namespace=${context.namespace} AND id=${id}`,
      },
    );
  }

  question(owner: string, id: string) {
    return this.get(owner, id);
  }

  pendingQuestion(owner: string, taskId: string) {
    return this.pending(owner, taskId);
  }
}
