import type { Database } from "bun:sqlite";
import type { BotTask, BotBulkRetryResult } from "../../shared/bots/contracts.js";
import { StorageSession } from "../../shared/storage/session.js";
import { botRecoveryInput } from "./recovery-input.js";
import { botExecutionRetryDetail, recoverBotTasks, type BotRecoveryRecords } from "./recovery-workflow.js";
import { botTaskData } from "./task-record.js";

function recoveryRecords(db: Database, owner: string): BotRecoveryRecords {
  return {
    receipt: (id) =>
      db
        .query<{ signature: string; result: string }, [string, string]>(
          "SELECT signature,result FROM bot_recoveries WHERE owner=? AND id=?",
        )
        .get(owner, id) ?? undefined,
    pending: () =>
      db
        .query<{ n: number }, [string]>(
          "SELECT COUNT(*) n FROM bot_tasks WHERE owner=? AND status IN ('queued','running')",
        )
        .get(owner)!.n,
    task(id) {
      const row = db
        .query<{ data: string }, [string, string]>(
          "SELECT data FROM bot_tasks WHERE owner=? AND id=? AND status!='deleted'",
        )
        .get(owner, id);
      return row ? (JSON.parse(row.data) as BotTask) : undefined;
    },
    requeue(id, task) {
      db.query("UPDATE bot_tasks SET status='queued',data=?,lease=NULL,leaseUntil=NULL WHERE owner=? AND id=?").run(
        botTaskData(task),
        owner,
        id,
      );
      db.query("INSERT INTO bot_events VALUES(?,?,?,?)").run(id, Date.now(), "resume", botExecutionRetryDetail);
      db.query("UPDATE bots SET data=json_remove(data,'$.executionRetryAt') WHERE owner=? AND id=?").run(
        owner,
        task.botId,
      );
    },
    remember(id, { signature, result }) {
      db.query("INSERT INTO bot_recoveries VALUES(?,?,?,?)").run(owner, id, signature, result);
    },
  };
}

export function retryFailedSQLiteBots(db: Database, owner: string, value: unknown): BotBulkRetryResult {
  const request = botRecoveryInput(value);
  const session = new StorageSession(
    "sync",
    { transaction: (work) => db.transaction(work).immediate() },
    "Bot recovery",
  );
  return session.transaction(() => recoverBotTasks(session, recoveryRecords(db, owner), request, 1000));
}
