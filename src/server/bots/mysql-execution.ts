import type { SQL } from "bun";
import { applyBotReview, botTaskAction } from "../../shared/bots/actions.js";
import { BotError, type BotTask, type BotReviewAnswer } from "../../shared/bots/contracts.js";
import { botTaskData } from "./task-record.js";
import {
  botExecutionBackoffMs,
  botExecutionBackoffReason,
  botExecutionLeaseMs,
  deferredBotExecution,
  stampBotExecution,
  startBotExecution,
} from "./task-execution.js";
import { botTaskState, botTaskView } from "../../shared/bots/task-state.js";
import type { MySQLBotContext } from "./mysql-context.js";
import type { MySQLBotProfiles } from "./mysql-profiles.js";
import type { MySQLBotQueries } from "./mysql-queries.js";
import { interruptBotTask, transitionBotTask } from "./task-lifecycle.js";

const parseTask = (data: string) => botTaskView(JSON.parse(data) as BotTask);
/** The original short decision column stays intact; caller-defined action codes have an additive projection. */
const actionId = (task: BotTask) =>
  task.input.actions?.some((action) => action.id === task.decision) ? task.decision : null;
const legacyDecision = (task: BotTask) => (actionId(task) ? null : task.decision);

async function renewBotTaskLease(sql: SQL, id: string, lease: string) {
  const now = Date.now();
  const result =
    await sql`UPDATE panda_force_bot_tasks SET leaseUntil=GREATEST(leaseUntil,${now + botExecutionLeaseMs}) WHERE id=${id} AND lease=${lease} AND status='running' AND leaseUntil>=${now}`;
  if (Number(result.affectedRows) === 1) return true;
  // MySQL reports zero changed rows when two renewals propose the same deadline.
  const current =
    await sql`SELECT id FROM panda_force_bot_tasks WHERE id=${id} AND lease=${lease} AND status='running' AND leaseUntil>=${Date.now()}`;
  return current.length === 1;
}

export async function appendMySQLBotEvent(sql: SQL, id: string, kind: string, detail: string) {
  await sql`INSERT INTO panda_force_bot_events(taskId,createdAt,kind,detail) VALUES(${id},${Date.now()},${kind},${detail})`;
}

/** The queue lock, lease transitions and event writes use the context's existing connection. */
export class MySQLBotExecution {
  constructor(
    private readonly context: MySQLBotContext,
    private readonly profiles: MySQLBotProfiles,
    private readonly queries: MySQLBotQueries,
  ) {}

  private async write(sql: SQL, task: BotTask, lease: string | null, leaseUntil: number | null) {
    await sql`UPDATE panda_force_bot_tasks SET status=${task.status},state=${botTaskState(task)},decision=${legacyDecision(task)},actionId=${actionId(task)},failure=${task.failure ?? null},updatedAt=${task.updatedAt},data=${botTaskData(task)},lease=${lease},leaseUntil=${leaseUntil} WHERE id=${task.id}`;
  }
  claim(excludedBots: readonly string[] = []) {
    return this.context.transaction(async (sql) => {
      await this.context.lock(sql, "queue");
      const now = Date.now();
      const expired =
        await sql`SELECT data FROM panda_force_bot_tasks WHERE status='running' AND leaseUntil<${now} ORDER BY leaseUntil LIMIT 100 FOR UPDATE`;
      for (const row of expired) {
        const task = parseTask(row.data);
        interruptBotTask(task, now);
        await this.write(sql, task, null, null);
        await appendMySQLBotEvent(sql, task.id, "recovered", task.status);
      }
      if (Number((await sql`SELECT COUNT(*) n FROM panda_force_bot_tasks WHERE status='running'`)[0].n) >= 4)
        return null;
      const rows = await sql.unsafe(
        `SELECT t.data FROM panda_force_bots b JOIN panda_force_bot_tasks t ON t.seq=CASE WHEN JSON_EXTRACT(b.data,'$.active')=TRUE THEN (SELECT q.seq FROM panda_force_bot_tasks q WHERE q.botId=b.id AND q.owner=b.owner AND q.status='queued' ORDER BY q.seq LIMIT 1) ELSE (SELECT q.seq FROM panda_force_bot_tasks q WHERE q.botId=b.id AND q.owner=b.owner AND q.status='queued' AND (q.actionId IS NOT NULL OR (q.decision IS NOT NULL AND q.decision!='review')) ORDER BY q.seq LIMIT 1) END WHERE NOT EXISTS(SELECT 1 FROM panda_force_bot_tasks r WHERE r.botId=b.id AND r.status='running') ${excludedBots.length ? `AND b.id NOT IN (${excludedBots.map(() => "?").join(",")})` : ""} AND (COALESCE(JSON_EXTRACT(b.data,'$.executionRetryAt'),0)<=? OR t.actionId IS NOT NULL OR (t.decision IS NOT NULL AND t.decision!='review')) ORDER BY t.seq LIMIT 1 FOR UPDATE`,
        [...excludedBots, now],
      );
      if (!rows.length) return null;
      const task = parseTask(rows[0].data),
        bot = await this.profiles.readBot(sql, task.owner, task.botId),
        lease = startBotExecution(task, now);
      await this.write(sql, task, lease, now + botExecutionLeaseMs);
      await appendMySQLBotEvent(sql, task.id, "running", "Processing started");
      return { task, bot, lease };
    });
  }

  heartbeat(id: string, lease: string) {
    return this.context.operation(() => renewBotTaskLease(this.context.pool, id, lease));
  }
  async deferExecution(task: BotTask, lease: string) {
    const next = await this.context.transaction(async (sql) => {
      const now = Date.now();
      const rows =
        await sql`SELECT id FROM panda_force_bot_tasks WHERE id=${task.id} AND owner=${task.owner} AND botId=${task.botId} AND status='running' AND lease=${lease} AND leaseUntil>=${now} FOR UPDATE`;
      if (!rows.length) throw new BotError("leaseLost", 409);
      const bot = await this.profiles.readBot(sql, task.owner, task.botId, true);
      bot.executionRetryAt = now + botExecutionBackoffMs;
      await this.profiles.put(sql, bot);
      const pending = deferredBotExecution(task, now);
      await this.write(sql, pending, null, null);
      await appendMySQLBotEvent(sql, task.id, "execution_deferred", botExecutionBackoffReason);
      return pending;
    });
    Object.assign(task, next);
    delete task.failure;
  }
  update(task: BotTask, lease: string, final = false) {
    return this.context.operation(async () => {
      const now = Date.now();
      stampBotExecution(task, now);
      const { pool } = this.context;
      const data = botTaskData(task);
      const result =
        await pool`UPDATE panda_force_bot_tasks SET data=${data},status=${task.status},state=${botTaskState(task)},decision=${legacyDecision(task)},actionId=${actionId(task)},failure=${task.failure ?? null},updatedAt=${task.updatedAt},lease=IF(${final},NULL,lease),leaseUntil=IF(${final},NULL,leaseUntil) WHERE id=${task.id} AND lease=${lease} AND leaseUntil>=${now}`;
      if (Number(result.affectedRows) === 1) return;
      if (!final) {
        // A non-final write can match the live lease without changing any bytes.
        const current =
          await pool`SELECT id FROM panda_force_bot_tasks WHERE id=${task.id} AND lease=${lease} AND leaseUntil>=${Date.now()} AND CAST(data AS BINARY)=CAST(${data} AS BINARY)`;
        if (current.length === 1) return;
      }
      throw new BotError("leaseLost", 409);
    });
  }
  review(owner: string, id: string, answer: BotReviewAnswer | string) {
    return this.context.transaction(async (sql) => {
      const task = await this.queries.readTask(sql, owner, id, true);
      const result = applyBotReview(task, answer);
      if (result.duplicate) return botTaskView(task);
      const cb = botTaskAction(task, task.decision)?.callback;
      if (cb) {
        if (!(await this.profiles.readBot(sql, owner, task.botId)).callbackHosts.includes(new URL(cb.url).hostname))
          throw new BotError("callbackHostDenied", 403);
      }
      task.updatedAt = Date.now();
      await this.write(sql, task, null, null);
      await appendMySQLBotEvent(sql, id, "manual", result.detail);
      return botTaskView(task);
    });
  }
  lifecycle(owner: string, id: string, action: "cancel" | "suspend" | "resume") {
    return this.context.transaction(async (sql) => {
      const current = await this.queries.readTask(sql, owner, id, true);
      const noOp =
        (action === "cancel" && current.status === "canceled") ||
        (action === "suspend" && current.status === "suspended") ||
        (action === "resume" && ["queued", "running"].includes(current.status));
      const next = transitionBotTask(current, action);
      if (noOp) return next;
      await this.write(sql, next, null, null);
      await appendMySQLBotEvent(sql, id, action, next.status);
      return next;
    });
  }
}
