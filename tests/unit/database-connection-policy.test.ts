import { expect, test } from "bun:test";
import {
  retryMySQLConnection,
  mysqlConnectionFailure,
  mysqlPoolTimeouts,
} from "../../src/server/database/connection-policy.js";
import { createDatabaseReadiness } from "../../src/server/database/health.js";
import type { SQL } from "bun";

test("transient connection recovery is bounded and uses exponential jitter instead of a tight loop", async () => {
  const delays: number[] = [];
  let attempts = 0;
  const value = await retryMySQLConnection(
    async () => {
      if (++attempts < 4) throw Object.assign(new Error("temporary"), { code: "ECONNRESET" });
      return "connected";
    },
    { attempts: 4, baseDelayMs: 1000, maxDelayMs: 2500 },
    {
      wait: async (ms) => {
        delays.push(ms);
      },
      random: () => 0.5,
    },
  );
  expect(value).toBe("connected");
  expect(delays).toEqual([900, 1800, 2250]);
  attempts = 0;
  await expect(
    retryMySQLConnection(
      async () => {
        attempts++;
        throw Object.assign(new Error("refused"), { code: "ECONNREFUSED" });
      },
      { attempts: 3, baseDelayMs: 0, maxDelayMs: 0 },
      { wait: async () => {} },
    ),
  ).rejects.toThrow("refused");
  expect(attempts).toBe(3);
});

test("host blocks, initial protocol rejections and authentication failures never create a retry storm", async () => {
  for (const error of [
    Object.assign(new Error("blocked"), { errno: 1129 }),
    Object.assign(new Error("rejected before authentication"), { code: "ERR_MYSQL_UNSUPPORTED_PROTOCOL_VERSION" }),
    Object.assign(new Error("access denied"), { errno: 1045, code: "ERR_MYSQL_ACCESS_DENIED_ERROR" }),
    new Error("unsupportedDatabaseServer"),
  ]) {
    let attempts = 0,
      sleeps = 0;
    await expect(
      retryMySQLConnection(
        async () => {
          attempts++;
          throw error;
        },
        { attempts: 6, baseDelayMs: 1, maxDelayMs: 10 },
        {
          wait: async () => {
            sleeps++;
          },
        },
      ),
    ).rejects.toBe(error);
    expect(attempts).toBe(1);
    expect(sleeps).toBe(0);
    expect(mysqlConnectionFailure(error)).not.toBe("transient");
  }
});

test("readiness coalesces slow probes, cancels timeouts and recovers after its cooldown", async () => {
  let time = 0,
    queries = 0,
    canceled = 0,
    fail = true;
  const sql = {
    unsafe: () => {
      queries++;
      if (!fail) return Object.assign(Promise.resolve([{ ready: 1 }]), { cancel() {} });
      return Object.assign(new Promise(() => {}), {
        cancel() {
          canceled++;
        },
      });
    },
  } as unknown as SQL;
  const ready = createDatabaseReadiness(sql, { now: () => time, timeoutMs: 10 });
  expect(await Promise.all([ready(), ready(), ready()])).toEqual([false, false, false]);
  expect(queries).toBe(1);
  expect(canceled).toBe(1);
  expect(await ready()).toBe(false);
  expect(queries).toBe(1);
  time = 5000;
  expect(await ready()).toBe(false);
  expect(queries).toBe(2);
  time = 14999;
  expect(await ready()).toBe(false);
  expect(queries).toBe(2);
  fail = false;
  time = 15000;
  expect(await ready()).toBe(true);
  expect(queries).toBe(3);
  expect(await ready()).toBe(true);
  expect(queries).toBe(3);
  expect(await createDatabaseReadiness(null)()).toBe(true);
});

test("pool expiry is enabled only on Bun versions that drain transactions on retirement", () => {
  const limits = { idleTimeout: 45, maxLifetime: 120 };
  for (const version of ["1.4.2", "1.4.3", "1.4.4-canary.1"])
    expect(mysqlPoolTimeouts(limits, version)).toEqual({ idleTimeout: 0, maxLifetime: 0 });
  for (const version of ["1.4.4", "1.5.0"]) expect(mysqlPoolTimeouts(limits, version)).toEqual(limits);
  expect(mysqlPoolTimeouts({ idleTimeout: 12, maxLifetime: 0 }, "1.4.4")).toEqual({
    idleTimeout: 12,
    maxLifetime: 0,
  });
});

test("only a transient readiness query may retry once within the existing deadline", async () => {
  for (const [failures, expected, attempts] of [
    [["ERR_MYSQL_LIFETIME_TIMEOUT"], true, 2],
    [["ECONNRESET", "ERR_MYSQL_CONNECTION_FAILED"], false, 2],
    [["ERR_MYSQL_ACCESS_DENIED_ERROR"], false, 1],
  ] as const) {
    const seen: string[] = [];
    const pool = {
      unsafe(query: string) {
        const code = failures[seen.length];
        seen.push(query);
        return Object.assign(
          code ? Promise.reject(Object.assign(new Error("failure"), { code })) : Promise.resolve([]),
          {
            cancel() {},
          },
        );
      },
    } as unknown as SQL;
    const ready = createDatabaseReadiness(pool);
    expect(await Promise.all([ready(), ready()])).toEqual([expected, expected]);
    expect(seen).toEqual(Array(attempts).fill("SELECT 1 AS ready"));
  }

  let queries = 0;
  let canceled = 0;
  let rejectLate: (error: unknown) => void = () => {};
  const pool = {
    unsafe() {
      queries++;
      return Object.assign(
        new Promise((_resolve, reject) => {
          rejectLate = reject;
        }),
        {
          cancel() {
            canceled++;
          },
        },
      );
    },
  } as unknown as SQL;
  expect(await createDatabaseReadiness(pool, { timeoutMs: 5 })()).toBe(false);
  rejectLate(Object.assign(new Error("connection closed"), { code: "ERR_MYSQL_CONNECTION_CLOSED" }));
  await Bun.sleep(0);
  expect(canceled).toBe(1);
  expect(queries).toBe(1);
});
