import type { CreationGoalStore } from "../goals/contracts.js";
import { CreationGoalWorkflow } from "./goal-workflow.js";
import type { MySQLCreationContext } from "./mysql-context.js";
import type { MySQLCreationLeases } from "./mysql-leases.js";
import type { MySQLCreationTasks } from "./mysql-tasks.js";
import { mysqlCreationActions } from "./action-receipts.js";

/** Goal operations borrow the shared namespace transaction and its connection. */
export class MySQLCreationGoals {
  readonly goals: CreationGoalStore;
  constructor(context: MySQLCreationContext, tasks: MySQLCreationTasks, leases: MySQLCreationLeases) {
    const workflow = new CreationGoalWorkflow(
      "async",
      { transaction: (work) => context.transaction(async () => work()) },
      {
        task: (owner, id) => tasks.get(owner, id),
        assertTask: (owner, id) => tasks.row(owner, id),
        assertExecution: (execution, now) => leases.assertExecution(execution, now),
        cancel: (owner, id, now) => tasks.cancel(owner, id, now),
        retry: (owner, id, operationId, now) => tasks.retry(owner, id, operationId, now),
        ...mysqlCreationActions(context),
        event: async (owner, id) => {
          const [row] =
            await context.sql`SELECT event FROM panda_force_creation_goals WHERE namespace=${context.namespace} AND owner=${owner} AND id=${id}`;
          return row ? String(row.event) : null;
        },
        save: (owner, id, event) =>
          context.sql`INSERT INTO panda_force_creation_goals(namespace,id,owner,event) VALUES(${context.namespace},${id},${owner},${event}) ON DUPLICATE KEY UPDATE event=VALUES(event)`,
      },
    );
    this.goals = {
      check: workflow.check.bind(workflow),
      read: workflow.read.bind(workflow),
      command: workflow.command.bind(workflow),
    };
  }
}
