import type { SQL } from "bun";
import { mysqlConnectionFailure } from "./connection-policy.js";

async function checkDatabase(sql: Pick<SQL, "unsafe">, timeoutMs: number) {
  let active: ReturnType<SQL["unsafe"]> | undefined;
  let expired = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<false>((resolve) => {
    timer = setTimeout(() => {
      expired = true;
      resolve(false);
      try {
        active?.cancel();
      } catch {
        // The driver can reject or close the active query while the deadline expires.
      }
    }, timeoutMs);
  });
  const read = async () => {
    for (let attempt = 0; attempt < 2; attempt++) {
      if (expired) return false;
      try {
        active = sql.unsafe("SELECT 1 AS ready");
        await active;
        return !expired;
      } catch (error) {
        if (mysqlConnectionFailure(error) !== "transient") return false;
      }
    }
    return false;
  };
  try {
    return await Promise.race([read(), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

/** Readiness shares the application pool, coalesces probes and backs off after a failure. Liveness is independent. */
export function createDatabaseReadiness(sql: SQL | null, options: { now?: () => number; timeoutMs?: number } = {}) {
  const now = options.now ?? Date.now;
  let result = sql === null,
    next = 0,
    failures = 0,
    pending: Promise<boolean> | null = null;
  return function ready(): Promise<boolean> {
    if (!sql) return Promise.resolve(true);
    if (pending) return pending;
    if (now() < next) return Promise.resolve(result);
    pending = (async () => {
      result = await checkDatabase(sql, options.timeoutMs ?? 2000);
      failures = result ? 0 : Math.min(failures + 1, 4);
      next = now() + (result ? 5000 : Math.min(30000, 5000 * 2 ** (failures - 1)));
      return result;
    })().finally(() => {
      pending = null;
    });
    return pending;
  };
}
