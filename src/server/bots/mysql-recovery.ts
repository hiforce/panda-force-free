import type { SQL } from "bun";
import type { BotBulkRetryResult, BotTask } from "../../shared/bots/contracts.js";
import { botCallbackStatus } from "../../shared/bots/task-state.js";
import { StorageSession } from "../../shared/storage/session.js";
import type { MySQLBotContext } from "./mysql-context.js";
import { botRecoveryInput } from "./recovery-input.js";
import { botExecutionRetryDetail, recoverBotTasks, type BotRecoveryRecords } from "./recovery-workflow.js";
import { botTaskData } from "./task-record.js";

function recoveryRecords(sql: SQL, owner: string): BotRecoveryRecords {
  return {
    async receipt(id) {
      const rows =
        await sql`SELECT signature,result FROM panda_force_bot_recoveries WHERE owner=${owner} AND id=${id} FOR UPDATE`;
      return rows[0];
    },
    async pending() {
      const rows =
        await sql`SELECT COUNT(*) n FROM panda_force_bot_tasks WHERE owner=${owner} AND status IN ('queued','running')`;
      return Number(rows[0].n);
    },
    async task(id) {
      const rows =
        await sql`SELECT data FROM panda_force_bot_tasks WHERE owner=${owner} AND id=${id} AND status!='deleted' FOR UPDATE`;
      return rows.length ? (JSON.parse(rows[0].data) as BotTask) : undefined;
    },
    async requeue(id, task) {
      task.callbackStatus = botCallbackStatus(task);
      await sql`UPDATE panda_force_bot_tasks SET status='queued',state='created',failure=NULL,updatedAt=${task.updatedAt},data=${botTaskData(task)},lease=NULL,leaseUntil=NULL WHERE owner=${owner} AND id=${id}`;
      await sql`INSERT INTO panda_force_bot_events(taskId,createdAt,kind,detail) VALUES(${id},${Date.now()},'resume',${botExecutionRetryDetail})`;
      await sql`UPDATE panda_force_bots SET data=JSON_REMOVE(data,'$.executionRetryAt') WHERE owner=${owner} AND id=${task.botId}`;
    },
    async remember(id, { signature, result }) {
      await sql`INSERT INTO panda_force_bot_recoveries(owner,id,signature,result) VALUES(${owner},${id},${signature},${result})`;
    },
  };
}

export function retryFailedMySQLBots(
  context: MySQLBotContext,
  owner: string,
  value: unknown,
  maxPendingPerOwner: number,
): Promise<BotBulkRetryResult> {
  const request = botRecoveryInput(value);
  const session = new StorageSession<"async", SQL>(
    "async",
    {
      transaction: (work) =>
        context.transaction(async (sql) => {
          await context.lock(sql, "queue");
          return work(sql);
        }),
    },
    "Bot recovery",
  );
  return session.transaction((sql) =>
    recoverBotTasks(session, recoveryRecords(sql, owner), request, maxPendingPerOwner),
  );
}
