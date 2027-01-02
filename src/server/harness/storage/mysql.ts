import { createHash } from "node:crypto";
import type { SQL } from "bun";
import { AsyncLocalStorage } from "node:async_hooks";
import { mysqlInteger } from "../../database/mysql-model.js";
import type { MySQLReader } from "../../database/mysql-transaction-session.js";
import { HarnessError } from "../../../shared/harness/contracts.js";
import type { HarnessMetadata, HarnessMetadataTransaction, HarnessRecord, HarnessRecordList } from "../ports.js";

/** Transactional row and key locks fence metadata and the corresponding committed JSONL offsets across application processes. */
export class MySQLHarnessMetadata implements HarnessMetadata {
  private readonly context = new AsyncLocalStorage<SQL>();
  constructor(private readonly pool: SQL) {}
  /** Let trusted read adapters reuse the active transaction connection without adopting its write fence. */
  readConnection<T>(read: (sql?: MySQLReader) => T): T {
    return read(this.context.getStore());
  }
  private port(sql: SQL, lock = false): HarnessMetadataTransaction {
    const fence = lock ? sql`FOR UPDATE` : sql``;
    const record = (row: HarnessRecord): HarnessRecord => ({
      ...row,
      revision: mysqlInteger(row.revision),
      updatedAt: mysqlInteger(row.updatedAt),
    });
    const locked = new Set<number>();
    const guard = async (key: string) => {
      if (!lock) return;
      const shard = 2 + createHash("sha256").update(key).digest().readUInt16BE();
      if (locked.has(shard)) return;
      await sql`INSERT INTO panda_force_harness_guard(id) VALUES(${shard}) ON DUPLICATE KEY UPDATE id=VALUES(id)`;
      locked.add(shard);
    };
    const get = async (id: string) => {
      // Fence the key before a missing-row read. InnoDB gap locks alone allow competing inserts to deadlock.
      await guard(id);
      const rows = await sql`SELECT * FROM panda_force_harness_records WHERE id=${id} ${fence}`;
      return rows[0] ? record(rows[0] as HarnessRecord) : null;
    };
    return {
      get,
      list: async (kind, owner, page) => {
        // Serialize competing list-then-create decisions, even for an empty bucket.
        await guard(JSON.stringify([kind, owner]));
        const owned = owner === undefined ? sql`` : sql`AND owner=${owner}`;
        const due = page?.updatedThrough === undefined ? sql`` : sql`AND updatedAt<=${page.updatedThrough}`;
        const order = page?.oldestFirst ? sql`ASC` : sql`DESC`;
        const limit = page ? sql`LIMIT ${page.limit}` : sql``;
        const rows =
          await sql`SELECT * FROM panda_force_harness_records WHERE kind=${kind} ${owned} ${due} ORDER BY updatedAt ${order},id ${limit} ${fence}`;
        return rows.map(record);
      },
      put: async (row, expected) => {
        if ((await get(row.id))?.revision !== (expected ?? undefined) || row.revision !== (expected ?? 0) + 1)
          throw new HarnessError("conflict", 409);
        if (expected === null || expected === undefined) {
          try {
            await sql`INSERT INTO panda_force_harness_records(id,kind,owner,revision,data,updatedAt) VALUES(${row.id},${row.kind},${row.owner},${row.revision},${row.data},${row.updatedAt})`;
          } catch (error) {
            if (error && typeof error === "object" && "errno" in error && Number(error.errno) === 1062)
              throw new HarnessError("conflict", 409);
            throw error;
          }
        } else
          await sql`UPDATE panda_force_harness_records SET kind=${row.kind},owner=${row.owner},revision=${row.revision},data=${row.data},updatedAt=${row.updatedAt} WHERE id=${row.id} AND revision=${expected}`;
      },
      remove: async (id, expected) => {
        if ((await get(id))?.revision !== expected) throw new HarnessError("conflict", 409);
        await sql`DELETE FROM panda_force_harness_records WHERE id=${id} AND revision=${expected}`;
      },
    };
  }
  async readMany(kind: string, owner: string, ids: readonly string[]) {
    if (!ids.length) return [];
    const rows = await this.pool.unsafe(
      "SELECT * FROM panda_force_harness_records WHERE kind=? AND owner=? AND id IN (" +
        ids.map(() => "?").join(",") +
        ")",
      [kind, owner, ...ids],
    );
    return (rows as HarnessRecord[]).map((row) => ({
      ...row,
      revision: mysqlInteger(row.revision),
      updatedAt: mysqlInteger(row.updatedAt),
    }));
  }
  read(id: string) {
    return this.port(this.pool).get(id);
  }
  list(kind: string, owner?: string, page?: HarnessRecordList) {
    return this.port(this.pool).list(kind, owner, page);
  }
  async transaction<T>(work: (transaction: HarnessMetadataTransaction) => Promise<T>) {
    // Limit isolation to this transaction so unrelated new keys do not share InnoDB gap locks.
    const connection = await this.pool.reserve();
    try {
      await connection`SET TRANSACTION ISOLATION LEVEL READ COMMITTED`;
      return await connection.begin(async (sql) => this.context.run(sql, () => work(this.port(sql, true))));
    } finally {
      connection.release();
    }
  }
  close() {}
}
