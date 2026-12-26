import { deleteMySQLProfile } from "./profile-deletion.js";
import { duplicateBotRecord as duplicate } from "./mysql-context.js";
import { MySQLBotProfiles } from "./mysql-profiles.js";
import { MySQLBotKeys } from "./mysql-keys.js";
import { MySQLBotQueries } from "./mysql-queries.js";
import { MySQLBotWorkspaceStorage } from "./workspace/mysql.js";
import { MySQLBotContext } from "./mysql-context.js";
import { SQL } from "bun";
import { retryFailedMySQLBots } from "./mysql-recovery.js";
import { BotError, botText, type BotConfig, botTaskInput, type BotTaskInput } from "../../shared/bots/contracts.js";
import { botTaskView } from "../../shared/bots/task-state.js";
import type { BotRepository } from "./repository.js";
import { taskSummary } from "./queue-query.js";
import { botTaskData } from "./task-record.js";
import { assertBotTaskCallbackHosts, botTaskFingerprint, newQueuedBotTask, replayBotTask } from "./task-submission.js";
import { appendMySQLBotEvent, MySQLBotExecution } from "./mysql-execution.js";
import { deleteMySQLBots } from "./mysql-deletion.js";

/** Asynchronous MySQL repository. Schema upgrades and application-wide activation are owned by the database coordinator. */
export class MySQLBotStore implements BotRepository {
  private sessions = new Set<string>();
  readonly avatars = { read: (owner: string, id: string) => this.profiles.avatars.read(owner, id) };
  private readonly context: MySQLBotContext;
  private readonly profiles: MySQLBotProfiles;
  private readonly credentials: MySQLBotKeys;
  private readonly queries: MySQLBotQueries;
  private readonly execution: MySQLBotExecution;
  readonly workspace: MySQLBotWorkspaceStorage;

  private constructor(
    private pool: SQL,
    private maxPendingPerOwner: number,
  ) {
    this.context = new MySQLBotContext(pool);
    this.profiles = new MySQLBotProfiles(this.context, this.sessions);
    this.credentials = new MySQLBotKeys(this.context, this.profiles);
    this.queries = new MySQLBotQueries(this.context);
    this.execution = new MySQLBotExecution(this.context, this.profiles, this.queries);
    this.workspace = new MySQLBotWorkspaceStorage(this.context);
  }
  static async open(pool: SQL, options: { maxPendingPerOwner?: number } = {}) {
    const maxPendingPerOwner = options.maxPendingPerOwner ?? 10000;
    if (!Number.isSafeInteger(maxPendingPerOwner) || maxPendingPerOwner < 1) throw new Error("invalidBotQueueCapacity");
    const store = new MySQLBotStore(pool, maxPendingPerOwner);
    for (const row of await pool`SELECT id FROM panda_force_bot_sessions`) store.sessions.add(row.id);
    return store;
  }

  bots = (...args: Parameters<MySQLBotProfiles["bots"]>) => this.profiles.bots(...args);
  bot = (...args: Parameters<MySQLBotProfiles["bot"]>) => this.profiles.bot(...args);

  async saveBot(bot: BotConfig) {
    const result = await this.context.transaction(async (sql) => {
      await this.context.lock(sql, "owner:" + bot.owner);
      return this.profiles.put(sql, bot);
    });
    if (result.sessionId) this.sessions.add(result.sessionId);
    return result;
  }
  createBot = (...args: Parameters<MySQLBotProfiles["createBot"]>) => this.profiles.createBot(...args);
  updateBot = (...args: Parameters<MySQLBotProfiles["updateBot"]>) => this.profiles.updateBot(...args);
  configureBot = (...args: Parameters<MySQLBotProfiles["configureBot"]>) => this.profiles.configureBot(...args);
  deleteBot(owner: string, id: string) {
    return deleteMySQLProfile(this.context, owner, id);
  }
  keys = (...args: Parameters<MySQLBotKeys["keys"]>) => this.credentials.keys(...args);
  issue = (...args: Parameters<MySQLBotKeys["issue"]>) => this.credentials.issue(...args);
  revoke = (...args: Parameters<MySQLBotKeys["revoke"]>) => this.credentials.revoke(...args);
  authenticate = (...args: Parameters<MySQLBotKeys["authenticate"]>) => this.credentials.authenticate(...args);
  event(id: string, kind: string, detail: string) {
    return this.context.operation(() => appendMySQLBotEvent(this.pool, id, kind, detail));
  }
  submit(bot: BotConfig, input: BotTaskInput, idem: string) {
    input = botTaskInput(input);
    const fingerprint = botTaskFingerprint(input);
    return this.context
      .transaction(async (sql) => {
        botText(idem, 256);
        const current = await this.profiles.readBot(sql, bot.owner, bot.id, true);
        assertBotTaskCallbackHosts(input, current.callbackHosts);
        const prior =
          await sql`SELECT fingerprint,status,data FROM panda_force_bot_tasks WHERE owner=${bot.owner} AND botId=${bot.id} AND idem=${idem}`;
        if (prior.length) return replayBotTask(prior[0], fingerprint);
        if (current.acceptingTasks === false) throw new BotError("botDisabled", 409);
        // This is an admission high-water mark, not a serialized owner counter. In-flight
        // transactions may overshoot it; pool bounds limit local concurrent admissions.
        // Task and event durability and idempotency remain transactional and exact.
        if (
          Number(
            (
              await sql`SELECT COUNT(*) n FROM panda_force_bot_tasks WHERE owner=${bot.owner} AND status IN ('queued','running')`
            )[0].n,
          ) >= this.maxPendingPerOwner
        )
          throw new BotError("queueFull", 429);
        const task = newQueuedBotTask(bot, input);
        const summary = taskSummary({ ...task, summary: input.input.text }).summary;
        await sql`INSERT INTO panda_force_bot_tasks(id,owner,botId,idem,fingerprint,status,state,lease,leaseUntil,externalTaskId,title,summary,decision,failure,createdAt,updatedAt,data) VALUES(${task.id},${task.owner},${task.botId},${idem},${fingerprint},'queued','created',NULL,NULL,${task.externalTaskId},${task.title ?? null},${summary},NULL,NULL,${task.createdAt},${task.updatedAt},${botTaskData(task)})`;
        await appendMySQLBotEvent(sql, task.id, "queued", "Task accepted");
        return { task: botTaskView(task), duplicate: false };
      })
      .catch(async (error: unknown) => {
        if (!(error instanceof BotError) || !duplicate(error.cause)) throw error;
        // A competing commit can win the unique idempotency key after our initial read.
        // Read outside the rolled-back transaction so its snapshot cannot hide the winner.
        return this.context.operation(async () => {
          const prior = await this
            .pool`SELECT fingerprint,status,data FROM panda_force_bot_tasks WHERE owner=${bot.owner} AND botId=${bot.id} AND idem=${idem}`;
          if (!prior.length) throw error;
          return replayBotTask(prior[0], fingerprint);
        });
      });
  }
  tasks = (...args: Parameters<MySQLBotQueries["tasks"]>) => this.queries.tasks(...args);
  botCounts = (...args: Parameters<MySQLBotQueries["botCounts"]>) => this.queries.botCounts(...args);
  retryFailed(owner: string, value: unknown) {
    return retryFailedMySQLBots(this.context, owner, value, this.maxPendingPerOwner);
  }
  taskSummaries = (...args: Parameters<MySQLBotQueries["taskSummaries"]>) => this.queries.taskSummaries(...args);
  queue = (...args: Parameters<MySQLBotQueries["queue"]>) => this.queries.queue(...args);

  task = (...args: Parameters<MySQLBotQueries["task"]>) => this.queries.task(...args);
  events = (...args: Parameters<MySQLBotQueries["events"]>) => this.queries.events(...args);
  private async tombstone(sql: SQL, id: string) {
    await sql`DELETE FROM panda_force_bot_events WHERE taskId=${id}`;
    await sql`UPDATE panda_force_bot_tasks SET status='deleted',state='canceled',lease=NULL,leaseUntil=NULL,data='{}',externalTaskId='',title=NULL,summary='',decision=NULL,actionId=NULL,failure=NULL,createdAt=0,updatedAt=0 WHERE id=${id}`;
  }
  deleteTask(owner: string, id: string) {
    return this.context.transaction(async (sql) => {
      const task = await this.queries.readTask(sql, owner, id, true);
      if (task.status === "running") throw new BotError("taskRunning", 409);
      await this.tombstone(sql, id);
    });
  }
  bulkDelete(owner: string, value: unknown, botId?: string) {
    return deleteMySQLBots(this.context, owner, value, botId);
  }
  claim = (...args: Parameters<MySQLBotExecution["claim"]>) => this.execution.claim(...args);
  heartbeat = (...args: Parameters<MySQLBotExecution["heartbeat"]>) => this.execution.heartbeat(...args);
  deferExecution = (...args: Parameters<MySQLBotExecution["deferExecution"]>) => this.execution.deferExecution(...args);
  update = (...args: Parameters<MySQLBotExecution["update"]>) => this.execution.update(...args);
  review = (...args: Parameters<MySQLBotExecution["review"]>) => this.execution.review(...args);
  lifecycle = (...args: Parameters<MySQLBotExecution["lifecycle"]>) => this.execution.lifecycle(...args);
  retention(owner: string) {
    return this.context.operation(async () => ({
      days: Number(
        (await this.pool`SELECT retentionDays FROM panda_force_bot_settings WHERE owner=${owner}`)[0]?.retentionDays ??
          5,
      ),
    }));
  }
  async setRetention(owner: string, days: unknown) {
    if (typeof days !== "number" || !Number.isInteger(days) || days < 1 || days > 365)
      throw new BotError("invalidInput");
    await this.context.operation(async () => {
      await this
        .pool`INSERT INTO panda_force_bot_settings(owner,retentionDays) VALUES(${owner},${days}) ON DUPLICATE KEY UPDATE retentionDays=VALUES(retentionDays)`;
    });
    return { days };
  }
  cleanup(now = Date.now(), limit = 100) {
    return this.context.transaction(async (sql) => {
      const rows = await sql.unsafe(
        "SELECT t.id FROM panda_force_bot_tasks t LEFT JOIN panda_force_bot_settings s ON s.owner=t.owner WHERE t.status IN ('kept','discarded','completed','canceled','callback_failed') AND t.updatedAt<? AND t.updatedAt < ? - COALESCE(s.retentionDays,5)*86400000 ORDER BY t.updatedAt,t.seq LIMIT ? FOR UPDATE",
        [now - 86400000, now, Math.min(Math.max(1, limit), 100)],
      );
      for (const row of rows) await this.tombstone(sql, row.id);
      return rows.length;
    });
  }
  async refreshSessions(ids: string[]) {
    const missing = [...new Set(ids.filter((id) => !this.sessions.has(id)))];
    for (let i = 0; i < missing.length; i += 500) {
      const batch = missing.slice(i, i + 500);
      const rows = await this.context.operation(() =>
        this.context.pool.unsafe(
          "SELECT id FROM panda_force_bot_sessions WHERE id IN (" + batch.map(() => "?").join(",") + ")",
          batch,
        ),
      );
      for (const row of rows) this.sessions.add(row.id);
    }
  }
  hasSession = (...args: Parameters<MySQLBotProfiles["hasSession"]>) => this.profiles.hasSession(...args);
  prepareSession = (...args: Parameters<MySQLBotProfiles["prepareSession"]>) => this.profiles.prepareSession(...args);
  setSession = (...args: Parameters<MySQLBotProfiles["setSession"]>) => this.profiles.setSession(...args);
  close() {
    this.sessions.clear();
  }
}
