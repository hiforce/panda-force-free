import type { SQL } from "bun";
import { createHash } from "node:crypto";
import { mysqlDocumentRecordDecoder } from "../database/mysql-record-decoder.js";
import { MySQLTransactionSession } from "../database/mysql-transaction-session.js";

const decode = mysqlDocumentRecordDecoder();

export class MySQLDocumentSession extends MySQLTransactionSession {
  constructor(pool: SQL) {
    super(pool, { lock: lockDocumentWrites, lockResource: lockExistingSpace, decode });
  }

  spaceTransaction<T>(id: string, work: () => T | Promise<T>): Promise<T> {
    return id ? this.transactionFor(id, work) : this.transaction(work);
  }
}

async function lockDocumentWrites(sql: SQL) {
  await sql`INSERT INTO panda_force_document_mutex(id) VALUES(1) ON DUPLICATE KEY UPDATE id=id`;
  await sql`SELECT id FROM panda_force_document_mutex WHERE id=1 FOR UPDATE`;
}

// Keep wide writers exclusive while mutations in distinct spaces share the gate.
async function lockExistingSpace(sql: SQL, id: string) {
  const [gate] = await sql`SELECT id FROM panda_force_document_mutex WHERE id=1 FOR SHARE`;
  if (!gate) return false;
  const [space] = await sql`SELECT id FROM panda_force_document_spaces WHERE id=${id} FOR UPDATE`;
  return !!space;
}

export const documentKeyHash = (value: string) => createHash("sha256").update(value).digest("hex");
