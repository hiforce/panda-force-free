import type { SQL, TransactionSQL } from "bun";
import { AsyncLocalStorage } from "node:async_hooks";
import { consistentMySQLRead } from "./consistent-read.js";

export type MySQLRow = Record<string, unknown>;
export type MySQLReader = Pick<SQL, "unsafe">;

interface TransactionPolicy {
  lock(sql: SQL): Promise<void>;
  lockResource?(sql: SQL, resource: string): Promise<boolean>;
  decode(row: MySQLRow): MySQLRow;
  beginWrite?<T>(work: (sql: SQL) => Promise<T>): Promise<T>;
}

type ConnectionScope = { sql: MySQLReader; kind: "snapshot" } | { sql: SQL; kind: "write"; resource: string | null };

/** Repositories in a domain transaction share its reserved connection and write authority. */
export class MySQLTransactionSession {
  private readonly context = new AsyncLocalStorage<ConnectionScope>();
  constructor(
    readonly pool: SQL,
    private readonly policy: TransactionPolicy,
  ) {}
  private get sql() {
    return this.context.getStore()?.sql ?? this.pool;
  }
  /** Let trusted read adapters reuse the active snapshot without adopting its transaction ownership. */
  readConnection<T>(read: (sql?: MySQLReader) => T): T {
    return read(this.context.getStore()?.sql);
  }
  private reuseWrite<T>(connection: ConnectionScope, resource: string | null, work: () => T | Promise<T>) {
    if (connection.kind !== "write" || (connection.resource !== null && connection.resource !== resource))
      throw new Error("databaseWriteTransactionRequired");
    return work();
  }
  async transaction<T>(work: () => T | Promise<T>): Promise<T> {
    const active = this.context.getStore();
    if (active) return this.reuseWrite(active, null, work);
    const write = (sql: SQL) => this.withinWriteConnection(sql, work);
    return this.policy.beginWrite ? this.policy.beginWrite(write) : this.pool.begin(write);
  }
  /** Isolate a failing write within the current wide transaction, using its reserved connection. */
  async transactionWithSavepoint<T>(work: () => T | Promise<T>): Promise<T> {
    const active = this.context.getStore();
    if (!active) return this.transaction(work);
    return this.reuseWrite(active, null, () => {
      const sql = active.sql;
      if (!("savepoint" in sql) || typeof sql.savepoint !== "function") throw new Error("databaseSavepointUnavailable");
      return (sql as TransactionSQL).savepoint(async () => work());
    });
  }
  /** A missing legacy gate or resource uses the whole-domain lock in a fresh transaction. */
  async transactionFor<T>(resource: string, work: () => T | Promise<T>): Promise<T> {
    const lockResource = this.policy.lockResource;
    if (!lockResource || !resource) throw new Error("databaseResourceLockUnavailable");
    const active = this.context.getStore();
    if (active) return this.reuseWrite(active, resource, work);
    const scoped = await this.pool.begin(async (sql) => {
      if (!(await lockResource(sql, resource))) return { locked: false } as const;
      const value = await this.context.run({ sql, kind: "write", resource }, work);
      return { locked: true, value } as const;
    });
    return scoped.locked ? scoped.value : this.transaction(work);
  }
  /** Trusted integration adapters attach a domain's lock to an existing write transaction. */
  async withinWriteConnection<T>(sql: SQL, work: () => T | Promise<T>): Promise<T> {
    const active = this.context.getStore();
    if (active) {
      if (active.sql !== sql) throw new Error("databaseTransactionConnectionMismatch");
      return this.reuseWrite(active, null, work);
    }
    await this.policy.lock(sql);
    return this.context.run({ sql, kind: "write", resource: null }, work);
  }
  transactionConnection<T>(work: (sql: SQL) => Promise<T>): Promise<T> {
    return this.transaction(() => {
      const active = this.context.getStore();
      if (active?.kind !== "write") throw new Error("databaseWriteTransactionRequired");
      return work(active.sql);
    });
  }
  async snapshot<T>(work: () => T | Promise<T>, reader?: MySQLReader): Promise<T> {
    if (this.context.getStore()) return work();
    const read = async (sql: MySQLReader) => this.context.run({ sql, kind: "snapshot" }, work);
    return reader ? read(reader) : consistentMySQLRead(this.pool, read, { readOnly: true });
  }
  async all<T = MySQLRow>(sql: string, values: unknown[] = [], reader?: MySQLReader): Promise<T[]> {
    const connection = this.context.getStore()?.sql ?? reader ?? this.pool;
    const rows = await connection.unsafe<MySQLRow[]>(sql, values);
    return rows.map((row) => this.policy.decode(row) as T);
  }
  async one<T = MySQLRow>(sql: string, values: unknown[] = [], reader?: MySQLReader): Promise<T | null> {
    return (await this.all<T>(sql, values, reader))[0] ?? null;
  }
  async run(sql: string, values: unknown[] = []) {
    if (this.context.getStore()?.kind === "snapshot") throw new Error("databaseWriteTransactionRequired");
    const result = await this.sql.unsafe<{ affectedRows?: number; count?: number }>(sql, values);
    return { changes: result.affectedRows ?? result.count ?? 0 };
  }
  statement(sql: string) {
    return { run: (...values: unknown[]) => this.run(sql, values) };
  }
}
