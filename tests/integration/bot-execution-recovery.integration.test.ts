import { expect, spyOn, test } from "bun:test";
import { SQL } from "bun";
import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { connect, createServer as createSocketServer, type Socket } from "node:net";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { BotStore } from "../../src/server/bots/store.js";
import { MySQLBotStore } from "../../src/server/bots/mysql-store.js";
import { MySQLBotContext } from "../../src/server/bots/mysql-context.js";
import { retryFailedMySQLBots } from "../../src/server/bots/mysql-recovery.js";
import { isolatedMySQLDatabase } from "../support/mysql-database.js";
import { waitFor } from "../support/app-fixture.mjs";
import { createBotFeature } from "../../src/server/bots/feature.js";
import { createRouter } from "../../src/server/http/router.js";
import { DatabaseRegistry } from "../../src/server/database/registry.js";
import { MySQLSchemaConnection } from "../../src/server/database/mysql-schema.js";
import { mysqlBotModule } from "../../src/server/database/modules/bots.js";

test("bulk retry API protects ownership and origin and replays its durable acknowledgment", async () => {
  const root = await mkdtemp(join(tmpdir(), "bot-recovery-api-")),
    store = new BotStore(":memory:");
  const parked = new Proxy(store, {
    get(target, key) {
      if (key === "claim") return () => null;
      const value = Reflect.get(target, key, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  const feature = createBotFeature({
    stateRoot: root,
    version: "test",
    connection: { mode: "isolated" },
    store: parked,
    owner: (context) => String(context.req.headers["x-test-owner"] ?? "alice"),
  });
  const dispatch = createRouter(feature.routes),
    server = createServer((req, res) => {
      void dispatch({ req, res, url: new URL(req.url!, "http://localhost") });
    });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = "http://127.0.0.1:" + (server.address() as { port: number }).port;
  const bot = store.createBot("alice", { code: "retry-api", name: "Retry" });
  const task = store.submit(
    bot,
    { externalTaskId: "retry", instructions: "Inspect", input: { text: "Evidence", images: [] } },
    "retry",
  ).task;
  Object.assign(task, { status: "review", failure: "execution" });
  store.db.query("UPDATE bot_tasks SET status='review',data=? WHERE id=?").run(JSON.stringify(task), task.id);
  const request = { id: randomUUID(), taskIds: [task.id] };
  const call = (headers = {}, body: unknown = request) =>
    fetch(base + "/api/bots/tasks/retry-failed", {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: JSON.stringify(body),
    });
  try {
    expect((await call({ origin: "https://untrusted.example" })).status).toBe(403);
    expect(await (await call({ "x-test-owner": "bob" })).json()).toMatchObject({ queued: 0, skipped: 1 });
    expect(store.task("alice", task.id).status).toBe("review");
    const first = await call();
    expect(first.status).toBe(200);
    const receipt = await first.json();
    expect(receipt).toMatchObject({ queued: 1, skipped: 0 });
    expect(await (await call()).json()).toEqual(receipt);
    expect((await call({}, { ...request, taskIds: [randomUUID()] })).status).toBe(409);
    expect(store.events("alice", task.id).filter((event) => event.kind === "resume")).toHaveLength(1);
  } finally {
    await feature.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await rm(root, { recursive: true, force: true });
  }
});

const configFile = process.env.PANDA_FORCE_TEST_MYSQL_CONFIG_FILE;

for (const driver of ["sqlite", "mysql"] as const) {
  test.skipIf(driver === "mysql" && !configFile)(
    `${driver} Bot lease renewal, progress replay and failed deferral preserve the active worker`,
    async () => {
      const database = driver === "mysql" ? await isolatedMySQLDatabase("botlease") : null;
      const sql = database?.sql;
      const sqlite = sql ? null : new BotStore(":memory:");
      let mysql: MySQLBotStore | undefined;
      try {
        if (sql) {
          await new DatabaseRegistry().register(mysqlBotModule).upgrade(new MySQLSchemaConnection(sql));
          mysql = await MySQLBotStore.open(sql);
        }
        const store = mysql ?? sqlite!;
        const bot = await store.createBot("alice", { code: "lease", name: "Lease" });
        const { task } = await store.submit(
          bot,
          { externalTaskId: "lease", instructions: "Inspect", input: { text: "Evidence", images: [] } },
          "lease",
        );
        const claimed = (await store.claim())!;
        expect(claimed.task.id).toBe(task.id);

        const setDeadline = async (value: number) => {
          if (sql) {
            await sql`UPDATE panda_force_bot_tasks SET leaseUntil=${value} WHERE id=${task.id}`;
          } else {
            sqlite!.db.query("UPDATE bot_tasks SET leaseUntil=? WHERE id=?").run(value, task.id);
          }
        };
        const deadline = async () =>
          sql
            ? Number((await sql`SELECT leaseUntil FROM panda_force_bot_tasks WHERE id=${task.id}`)[0].leaseUntil)
            : sqlite!.db
                .query<{ leaseUntil: number }, [string]>("SELECT leaseUntil FROM bot_tasks WHERE id=?")
                .get(task.id)!.leaseUntil;
        const laterDeadline = Date.now() + 120_000;
        await setDeadline(laterDeadline);
        expect(await store.heartbeat(task.id, claimed.lease)).toBe(true);
        expect(await store.heartbeat(task.id, "different-worker")).toBe(false);
        expect(await deadline()).toBe(laterDeadline);

        const savedAt = Date.now();
        const clock = spyOn(Date, "now").mockReturnValue(savedAt);
        try {
          claimed.task.reason = "Persistent progress";
          await store.update(claimed.task, claimed.lease);
          await store.update(claimed.task, claimed.lease);
          expect(await store.task("alice", task.id)).toMatchObject({
            updatedAt: savedAt,
            reason: "Persistent progress",
          });
          await expect(
            Promise.resolve().then(() => store.update(claimed.task, "different-worker")),
          ).rejects.toMatchObject({ code: "leaseLost" });
        } finally {
          clock.mockRestore();
        }

        const expired = Date.now() - 10_000;
        await setDeadline(expired);
        expect(await store.heartbeat(task.id, claimed.lease)).toBe(false);
        expect(await deadline()).toBe(expired);

        await expect(Promise.resolve().then(() => store.update(claimed.task, claimed.lease))).rejects.toMatchObject({
          code: "leaseLost",
        });
        expect(await store.claim()).toBeNull();
        expect((await store.task("alice", task.id)).status).toBe("review");
        expect((await store.events("alice", task.id)).filter(({ kind }) => kind === "recovered")).toHaveLength(1);

        const next = await store.submit(bot, task.input, "defer");
        const worker = (await store.claim())!;
        expect(worker.task.id).toBe(next.task.id);
        const running = structuredClone(worker.task);
        if (sql) {
          await sql.unsafe(
            "CREATE TRIGGER reject_deferral BEFORE INSERT ON panda_force_bot_events FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Injected event failure'",
          );
        } else {
          sqlite!.db.exec(
            "CREATE TRIGGER reject_deferral BEFORE INSERT ON bot_events BEGIN SELECT RAISE(ABORT,'Injected event failure'); END",
          );
        }
        try {
          await expect(Promise.resolve().then(() => store.deferExecution(worker.task, worker.lease))).rejects.toThrow();
          expect(worker.task).toEqual(running);
          expect(await store.task("alice", worker.task.id)).toMatchObject({ status: "running" });
          expect((await store.bot("alice", bot.id)).executionRetryAt).toBeUndefined();
          expect(await store.heartbeat(worker.task.id, worker.lease)).toBe(true);
        } finally {
          if (sql) await sql.unsafe("DROP TRIGGER reject_deferral");
          else sqlite!.db.exec("DROP TRIGGER reject_deferral");
        }
        await store.deferExecution(worker.task, worker.lease);
        await expect(Promise.resolve().then(() => store.update(worker.task, worker.lease, true))).rejects.toMatchObject(
          {
            code: "leaseLost",
          },
        );
        expect(await store.task("alice", worker.task.id)).toMatchObject({
          status: "queued",
          reason: "modelRateLimited",
        });
        expect(
          (await store.events("alice", worker.task.id)).filter(({ kind }) => kind === "execution_deferred"),
        ).toHaveLength(1);
      } finally {
        sqlite?.close();
        mysql?.close();
        await database?.close();
      }
    },
  );
}

test.skipIf(!configFile)(
  "MySQL durable recovery receipts and provider backoff protect original tasks across peers",
  async () => {
    const config = await Bun.file(configFile!).json();
    if (config.hostname !== "127.0.0.1" || config.database !== "panda_force_test")
      throw Error("Use an isolated MySQL fixture");
    const sql = new SQL({ ...config, adapter: "mysql", max: 4 }),
      owner = "recovery-" + randomUUID();
    let store: MySQLBotStore | undefined;
    try {
      const registry = new DatabaseRegistry().register(mysqlBotModule),
        connection = new MySQLSchemaConnection(sql);
      await registry.upgrade(connection);
      expect((await mysqlBotModule.inspect!(connection)).length).toBe(0);
      store = await MySQLBotStore.open(sql);
      const peer = await MySQLBotStore.open(sql);
      const bot = await store.createBot(owner, { code: "recovery", name: "Recovery" });
      const submitted = await store.submit(
        bot,
        { externalTaskId: "fixture", instructions: "Inspect", input: { text: "Evidence", images: [] } },
        "original",
      );
      const claim = (await store.claim())!;
      expect(claim.task.id).toBe(submitted.task.id);
      await store.deferExecution(claim.task, claim.lease);
      expect((await store.task(owner, submitted.task.id)).status).toBe("queued");
      expect(await peer.claim()).toBeNull();
      await expect(store.deferExecution(claim.task, claim.lease)).rejects.toMatchObject({ code: "leaseLost" });
      await store.updateBot(owner, bot.id, { model: "healthy-fixture" });
      const resumed = (await peer.claim())!;
      expect(resumed.task.id).toBe(submitted.task.id);
      Object.assign(resumed.task, { status: "review", failure: "execution", decision: null });
      await peer.update(resumed.task, resumed.lease, true);
      const request = { id: randomUUID(), taskIds: [submitted.task.id] };
      const receipts = await Promise.all([store.retryFailed(owner, request), peer.retryFailed(owner, request)]);
      expect(receipts[0]).toEqual(receipts[1]);
      expect(receipts[0]).toMatchObject({ queued: 1, skipped: 0 });
      expect((await peer.events(owner, submitted.task.id)).filter((event) => event.kind === "resume")).toHaveLength(1);
      const queued = (await peer.claim())!;
      Object.assign(queued.task, { status: "review", failure: "execution", decision: null });
      await peer.update(queued.task, queued.lease, true);
      expect(await store.retryFailed(owner, request)).toEqual(receipts[0]);
      expect((await store.task(owner, submitted.task.id)).status).toBe("review");
      await expect(peer.retryFailed(owner, { ...request, taskIds: [randomUUID()] })).rejects.toMatchObject({
        code: "idempotencyConflict",
      });
    } finally {
      store?.close();
      await sql`DELETE FROM panda_force_bot_events WHERE taskId IN (SELECT id FROM panda_force_bot_tasks WHERE owner=${owner})`;
      await sql`DELETE FROM panda_force_bot_tasks WHERE owner=${owner}`;
      await sql`DELETE FROM panda_force_bots WHERE owner=${owner}`;
      await sql`DELETE FROM panda_force_bot_recoveries WHERE owner=${owner}`;
      await sql.close();
    }
  },
  60000,
);

test.skipIf(!configFile)(
  "a dropped MySQL connection rolls back or replays only the committed Bot recovery receipt",
  async () => {
    const database = await isolatedMySQLDatabase("botretry");
    const sql = database.sql;
    const input = await Bun.file(configFile!).json();
    const pairs = new Map<Socket, Socket>();
    const link = createSocketServer((client) => {
      const server = connect(input.port, input.hostname);
      pairs.set(client, server);
      client.on("error", () => {});
      server.on("error", () => client.destroy());
      client.on("close", () => {
        pairs.delete(client);
        server.destroy();
      });
      server.on("close", () => client.destroy());
      client.pipe(server).pipe(client);
    });
    let wire: SQL | undefined;
    let store: MySQLBotStore | undefined;
    try {
      await new Promise<void>((resolve) => link.listen(0, "127.0.0.1", resolve));
      const address = link.address() as { port: number };
      const schema = (await sql`SELECT DATABASE() selected`)[0].selected;
      await new DatabaseRegistry().register(mysqlBotModule).upgrade(new MySQLSchemaConnection(sql));
      wire = new SQL({ ...input, port: address.port, database: schema, adapter: "mysql", max: 1 });
      store = await MySQLBotStore.open(sql);
      const owner = "recovery-wire-fixture";
      const bot = await store.createBot(owner, { code: "recovery", name: "Recovery" });
      const { task } = await store.submit(
        bot,
        { externalTaskId: "wire", instructions: "Inspect", input: { text: "Evidence", images: [] } },
        "wire",
      );
      const backoff = Date.now() + 300_000;
      async function markReview() {
        const claimed = (await store!.claim())!;
        expect(claimed.task.id).toBe(task.id);
        Object.assign(claimed.task, { status: "review", failure: "execution", decision: null });
        await store!.update(claimed.task, claimed.lease, true);
        await sql`UPDATE panda_force_bots SET data=JSON_SET(data,'$.executionRetryAt',${backoff}) WHERE id=${bot.id}`;
      }
      const receipt = async (id: string) =>
        (await sql`SELECT result FROM panda_force_bot_recoveries WHERE owner=${owner} AND id=${id}`)[0]?.result;
      const backoffValue = async () =>
        (await sql`SELECT JSON_EXTRACT(data,'$.executionRetryAt') retryAt FROM panda_force_bots WHERE id=${bot.id}`)[0]
          .retryAt;
      const resumes = async () => (await store!.events(owner, task.id)).filter(({ kind }) => kind === "resume");

      const begin = wire.begin.bind(wire);
      async function loseConnection(id: string, commit: boolean) {
        let attempts = 0;
        const reachedCommit = Promise.withResolvers<void>();
        wire!.begin = ((work: (tx: SQL) => Promise<unknown>) =>
          begin(async (tx) => {
            attempts++;
            const result = await work(tx);
            expect(pairs.size).toBe(1);
            for (const [client, server] of pairs)
              if (commit) server.unpipe(client);
              else client.destroy();
            reachedCommit.resolve();
            return result;
          })) as typeof wire.begin;
        const failure = retryFailedMySQLBots(new MySQLBotContext(wire!), owner, { id, taskIds: [task.id] }, 1000).then(
          () => null,
          (error: unknown) => error,
        );
        try {
          await Promise.race([
            reachedCommit.promise,
            failure.then((cause) => {
              throw new Error("The connection failed before reaching the commit boundary", { cause });
            }),
          ]);
          if (commit) {
            expect(JSON.parse(await waitFor(() => receipt(id), 5000))).toMatchObject({ id, queued: 1 });
          }
        } finally {
          for (const client of pairs.keys()) client.destroy();
          expect(await failure).toMatchObject({ code: "unavailable", status: 503 });
        }
        expect(attempts).toBe(1);
      }

      await markReview();
      const rolledBack = randomUUID();
      await loseConnection(rolledBack, false);
      expect(await receipt(rolledBack)).toBeUndefined();
      expect((await store.task(owner, task.id)).status).toBe("review");
      expect(Number(await backoffValue())).toBe(backoff);
      expect(await resumes()).toHaveLength(0);
      expect(await store.retryFailed(owner, { id: rolledBack, taskIds: [task.id] })).toMatchObject({ queued: 1 });
      expect(await resumes()).toHaveLength(1);

      await markReview();
      const committed = randomUUID();
      await loseConnection(committed, true);
      expect((await store.task(owner, task.id)).status).toBe("queued");
      expect(await backoffValue()).toBeNull();
      expect(await resumes()).toHaveLength(2);
      await markReview();
      expect(await store.retryFailed(owner, { id: committed, taskIds: [task.id] })).toEqual(
        JSON.parse(await receipt(committed)),
      );
      await expect(store.retryFailed(owner, { id: committed, taskIds: [randomUUID()] })).rejects.toMatchObject({
        code: "idempotencyConflict",
        status: 409,
      });
      expect((await store.task(owner, task.id)).status).toBe("review");
      expect(Number(await backoffValue())).toBe(backoff);
      expect(await resumes()).toHaveLength(2);
    } finally {
      store?.close();
      for (const client of pairs.keys()) client.destroy();
      await wire?.close({ timeout: 1 });
      await new Promise<void>((resolve) => link.close(() => resolve()));
      await database.close();
    }
  },
  30000,
);
