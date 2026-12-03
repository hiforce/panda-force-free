import type { SQL } from "bun";
import { consistentMySQLRead } from "./consistent-read.js";
import { mysqlInteger } from "./mysql-model.js";
import { MySQLTransactionSession, type MySQLReader, type MySQLRow } from "./mysql-transaction-session.js";

export type BorrowMySQLReader = <T>(read: (reader?: MySQLReader) => T) => T;

interface MySQLSessionOptions {
  mutexTable: string;
  numericColumns?: readonly string[];
  transactionConnection?: <T>(work: (sql: SQL) => Promise<T>) => Promise<T>;
  readConnection?: BorrowMySQLReader;
}

/** Publication metadata shares a write fence and can read committed state without acquiring it. */
export class MySQLSession {
  private readonly session: MySQLTransactionSession;
  private readonly borrowRead: BorrowMySQLReader;

  constructor(pool: SQL, options: MySQLSessionOptions) {
    if (!/^panda_force_[a-zA-Z0-9_]{1,52}$/.test(options.mutexTable)) throw Error("invalidDatabaseIdentifier");
    const mutex = "`" + options.mutexTable + "`";
    const integerFields = new Set(options.numericColumns ?? []);
    this.borrowRead = options.readConnection ?? ((read) => read());
    this.session = new MySQLTransactionSession(pool, {
      beginWrite: options.transactionConnection ?? ((work) => consistentMySQLRead(pool, work)),
      async lock(sql) {
        await sql.unsafe(`INSERT INTO ${mutex}(id) VALUES(1) ON DUPLICATE KEY UPDATE id=id`);
        await sql.unsafe(`SELECT id FROM ${mutex} WHERE id=1 FOR UPDATE`);
      },
      decode(row) {
        return Object.fromEntries(
          Object.entries(row).map(([key, value]) => [
            key,
            value !== null && (typeof value === "number" || typeof value === "bigint" || integerFields.has(key))
              ? mysqlInteger(value)
              : value,
          ]),
        );
      },
    });
  }

  read<T>(work: () => T | Promise<T>): Promise<T> {
    return this.borrowRead((reader) => this.session.snapshot(work, reader));
  }

  write<T>(work: () => T | Promise<T>): Promise<T> {
    return this.session.transaction(work);
  }

  all<T = MySQLRow>(statement: string, values: readonly unknown[] = []): Promise<T[]> {
    return this.borrowRead((reader) => this.session.all<T>(statement, [...values], reader));
  }

  one<T = MySQLRow>(statement: string, values: readonly unknown[] = []): Promise<T | null> {
    return this.borrowRead((reader) => this.session.one<T>(statement, [...values], reader));
  }

  execute(statement: string, values: readonly unknown[] = []): Promise<{ changes: number; lastInsertRowid: number }> {
    return this.session.transactionConnection(async (sql) => {
      const result = await sql.unsafe(statement, [...values] as never[]);
      return {
        changes: mysqlInteger(result.affectedRows ?? 0),
        lastInsertRowid: mysqlInteger(result.lastInsertRowid ?? 0),
      };
    });
  }
}
