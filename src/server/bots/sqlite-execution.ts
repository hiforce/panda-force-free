import type { Database } from "bun:sqlite";
import { applyBotReview, botTaskAction } from "../../shared/bots/actions.js";
import { BotError, type BotConfig, type BotTask, type BotReviewAnswer } from "../../shared/bots/contracts.js";
import { botTaskData } from "./task-record.js";
import {
  botExecutionBackoffMs,
  botExecutionBackoffReason,
  botExecutionLeaseMs,
  deferredBotExecution,
  stampBotExecution,
  startBotExecution,
} from "./task-execution.js";
import { botTaskView } from "../../shared/bots/task-state.js";
import { interruptBotTask } from "./task-lifecycle.js";
import type { SQLiteBotProfiles } from "./sqlite-profiles.js";
import type { SQLiteBotQueries } from "./sqlite-queries.js";

type Row = { data: string };

/** Execution transitions share the immediate transaction with their queue and audit writes. */
export class SQLiteBotExecution {
  constructor(
    private readonly db: Database,
    private readonly profiles: SQLiteBotProfiles,
    private readonly queries: SQLiteBotQueries,
    private readonly event: (id: string, kind: string, detail: string) => void,
  ) {}
  claim(excludedBots: readonly string[] = []): { task: BotTask; bot: BotConfig; lease: string } | null {
    return this.db
      .transaction(() => {
        const now = Date.now();
        const expired = this.db
          .query<Row, [number]>("SELECT data FROM bot_tasks WHERE status='running' AND leaseUntil<?")
          .all(now);
        for (const r of expired) {
          const t: BotTask = JSON.parse(r.data);
          interruptBotTask(t, now);
          this.db
            .query("UPDATE bot_tasks SET status=?,lease=NULL,leaseUntil=NULL,data=? WHERE id=?")
            .run(t.status, botTaskData(t), t.id);
          this.event(t.id, "recovered", t.status);
        }
        const row = this.db
          .query<Row, (string | number)[]>(
            `SELECT t.data FROM bots b JOIN bot_tasks t ON t.rowid=CASE WHEN json_extract(b.data,'$.active')=1 THEN
             (SELECT q.rowid FROM bot_tasks q WHERE q.status='queued' AND q.botId=b.id AND q.owner=b.owner ORDER BY q.rowid LIMIT 1)
             ELSE (SELECT q.rowid FROM bot_tasks q WHERE q.status='queued' AND q.botId=b.id AND q.owner=b.owner AND json_extract(q.data,'$.decision') IS NOT NULL AND json_extract(q.data,'$.decision')!='review' ORDER BY q.rowid LIMIT 1) END
           WHERE NOT EXISTS(SELECT 1 FROM bot_tasks r WHERE r.status='running' AND r.botId=b.id)
           ${excludedBots.length ? `AND b.id NOT IN (${excludedBots.map(() => "?").join(",")})` : ""}
           AND (COALESCE(json_extract(b.data,'$.executionRetryAt'),0)<=? OR (json_extract(t.data,'$.decision') IS NOT NULL AND json_extract(t.data,'$.decision')!='review'))
           ORDER BY t.rowid LIMIT 1`,
          )
          .get(...excludedBots, now);
        if (row) {
          const task: BotTask = JSON.parse(row.data),
            bot = this.profiles.bot(task.owner, task.botId),
            lease = startBotExecution(task, now);
          this.db
            .query("UPDATE bot_tasks SET status='running',lease=?,leaseUntil=?,data=? WHERE id=?")
            .run(lease, now + botExecutionLeaseMs, botTaskData(task), task.id);
          this.event(task.id, "running", "Processing started");
          return { task, bot, lease };
        }
        return null;
      })
      .immediate();
  }

  heartbeat(id: string, lease: string) {
    const now = Date.now();
    return (
      this.db
        .query(
          "UPDATE bot_tasks SET leaseUntil=MAX(leaseUntil,?) WHERE id=? AND lease=? AND status='running' AND leaseUntil>=?",
        )
        .run(now + botExecutionLeaseMs, id, lease, now).changes === 1
    );
  }
  deferExecution(task: BotTask, lease: string) {
    const next = this.db
      .transaction(() => {
        const now = Date.now();
        const active = this.db
          .query(
            "SELECT id FROM bot_tasks WHERE id=? AND owner=? AND botId=? AND status='running' AND lease=? AND leaseUntil>=?",
          )
          .get(task.id, task.owner, task.botId, lease, now);
        if (!active) throw new BotError("leaseLost", 409);
        const bot = this.profiles.bot(task.owner, task.botId);
        bot.executionRetryAt = now + botExecutionBackoffMs;
        this.profiles.saveBot(bot);
        const pending = deferredBotExecution(task, now);
        this.writeWithLease(pending, lease, true, now);
        this.event(task.id, "execution_deferred", botExecutionBackoffReason);
        return pending;
      })
      .immediate();
    Object.assign(task, next);
    delete task.failure;
  }
  update(task: BotTask, lease: string, final = false) {
    const now = Date.now();
    stampBotExecution(task, now);
    this.writeWithLease(task, lease, final, now);
  }
  private writeWithLease(task: BotTask, lease: string, final: boolean, now: number) {
    const result = this.db
      .query(
        "UPDATE bot_tasks SET data=?,status=?,lease=CASE WHEN ? THEN NULL ELSE lease END,leaseUntil=CASE WHEN ? THEN NULL ELSE leaseUntil END WHERE id=? AND lease=? AND leaseUntil>=?",
      )
      .run(botTaskData(task), task.status, final ? 1 : 0, final ? 1 : 0, task.id, lease, now);
    if (result.changes !== 1) throw new BotError("leaseLost", 409);
  }
  review(owner: string, id: string, answer: BotReviewAnswer | string) {
    return this.db
      .transaction(() => {
        const task = this.queries.task(owner, id);
        const result = applyBotReview(task, answer);
        if (result.duplicate) return botTaskView(task);
        const callback = botTaskAction(task, task.decision)?.callback;
        if (callback) {
          if (!this.profiles.bot(owner, task.botId).callbackHosts.includes(new URL(callback.url).hostname))
            throw new BotError("callbackHostDenied", 403);
        }
        task.updatedAt = Date.now();
        this.db.query("UPDATE bot_tasks SET data=?,status=? WHERE id=?").run(botTaskData(task), task.status, id);
        this.event(id, "manual", result.detail);
        return botTaskView(task);
      })
      .immediate();
  }
}
