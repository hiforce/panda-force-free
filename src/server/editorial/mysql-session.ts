import type { SQL } from "bun";
import { mysqlDocumentRecordDecoder } from "../database/mysql-record-decoder.js";
import { MySQLTransactionSession } from "../database/mysql-transaction-session.js";

const decode = mysqlDocumentRecordDecoder([
  "sequence",
  "attempts",
  "generation",
  "budget",
  "leaseUntil",
  "applied",
  "own",
  "total",
]);

export class MySQLEditorialSession extends MySQLTransactionSession {
  constructor(pool: SQL) {
    super(pool, { lock: lockEditorialWrites, lockResource: lockEditorialResource, decode });
  }

  proposalTransaction<T>(id: string, work: () => T | Promise<T>): Promise<T> {
    return this.transactionFor(id && "proposal:" + id, work);
  }

  queueTransaction<T>(work: () => T | Promise<T>): Promise<T> {
    return this.transactionFor("job-queue", work);
  }
}

async function lockEditorialWrites(sql: SQL) {
  await sql`INSERT INTO panda_force_editorial_mutex(id) VALUES(1) ON DUPLICATE KEY UPDATE id=id`;
  await sql`SELECT id FROM panda_force_editorial_mutex WHERE id=1 FOR UPDATE`;
}

// Existing wide writers and old installations still take the exclusive domain gate.
async function lockEditorialResource(sql: SQL, resource: string) {
  const [gate] = await sql`SELECT id FROM panda_force_editorial_mutex WHERE id=1 FOR SHARE`;
  if (!gate) return false;
  if (resource === "job-queue") {
    // The second row coordinates queue ordering without blocking independent proposals.
    await sql`INSERT INTO panda_force_editorial_mutex(id) VALUES(2) ON DUPLICATE KEY UPDATE id=id`;
    return true;
  }
  if (!resource.startsWith("proposal:")) throw new Error("databaseResourceLockUnavailable");
  const id = resource.slice("proposal:".length);
  const [proposal] = await sql`SELECT id FROM panda_force_editorial_proposals WHERE id=${id} FOR UPDATE`;
  return !!proposal;
}
