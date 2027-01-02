import { reportDiagnostic } from "../../../shared/diagnostics.js";
import { Database } from "bun:sqlite";
import { chmodSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { HarnessError } from "../../../shared/harness/contracts.js";
import type { HarnessMetadata, HarnessMetadataTransaction, HarnessRecord, HarnessRecordList } from "../ports.js";

/** Readers see committed offsets while a writer prepares JSONL frames and stages metadata on its connection. */
export class SQLiteHarnessMetadata implements HarnessMetadata {
  private readonly writer: Database;
  private readonly db: Database;
  private tail: Promise<unknown> = Promise.resolve();
  private closed = false;
  constructor(path: string) {
    if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    this.db = new Database(path, { create: true, strict: true });
    if (path !== ":memory:") chmodSync(path, 0o600);
    this.db.exec(
      "PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000; PRAGMA synchronous=FULL; PRAGMA temp_store=MEMORY;",
    );
    const version = this.db.query<{ user_version: number }, []>("PRAGMA user_version").get()!.user_version;
    if (version > 1) {
      this.db.close();
      throw new HarnessError("unavailable", 503);
    }
    this.db.exec(`CREATE TABLE IF NOT EXISTS harness_records(
      id TEXT PRIMARY KEY,kind TEXT NOT NULL,owner TEXT NOT NULL,revision INTEGER NOT NULL,data TEXT NOT NULL,updatedAt INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS harness_records_owner_kind ON harness_records(owner,kind,updatedAt);
      PRAGMA user_version=1;
      CREATE TEMP TABLE pending(id TEXT PRIMARY KEY,kind TEXT,owner TEXT,revision INTEGER,data TEXT,updatedAt INTEGER);
      CREATE TEMP VIEW working_records AS
        SELECT * FROM harness_records r WHERE NOT EXISTS (SELECT 1 FROM pending p WHERE p.id=r.id)
        UNION ALL SELECT * FROM pending WHERE revision IS NOT NULL;`);
    // This separate, empty lock file protects history offsets across processes. No business data lives in it.
    this.writer = new Database(path === ":memory:" ? path : path + ".writer", { create: true, strict: true });
    if (path !== ":memory:") chmodSync(path + ".writer", 0o600);
    this.writer.exec("PRAGMA busy_timeout=0");
  }
  private serialize<T>(work: () => Promise<T>): Promise<T> {
    if (this.closed) return Promise.reject(new HarnessError("unavailable", 503));
    const operation = this.tail.then(work, work);
    this.tail = operation.catch(() => {});
    return operation;
  }
  private transactionPort(signal?: AbortSignal): HarnessMetadataTransaction {
    const table = signal ? "working_records" : "harness_records";
    const get = (id: string) => {
      signal?.throwIfAborted();
      return this.db.query<HarnessRecord, [string]>(`SELECT * FROM ${table} WHERE id=?`).get(id);
    };
    return {
      get: async (id) => get(id),
      list: async (kind, owner, page) => {
        signal?.throwIfAborted();
        const ownership = owner === undefined ? "" : " AND owner=?";
        const due = page?.updatedThrough === undefined ? "" : " AND updatedAt<=?";
        const order = page?.oldestFirst ? "ASC" : "DESC";
        const limit = page ? " LIMIT ?" : "";
        const args: (string | number)[] = owner === undefined ? [kind] : [kind, owner];
        if (page?.updatedThrough !== undefined) args.push(page.updatedThrough);
        return this.db
          .query<HarnessRecord, (string | number)[]>(
            `SELECT * FROM ${table} WHERE kind=?${ownership}${due} ORDER BY updatedAt ${order},id${limit}`,
          )
          .all(...(page ? [...args, page.limit] : args));
      },
      put: async (row, expected) => {
        const current = get(row.id);
        if ((current?.revision ?? null) !== expected || row.revision !== (expected ?? 0) + 1)
          throw new HarnessError("conflict", 409);
        this.db
          .query("INSERT OR REPLACE INTO pending VALUES(?,?,?,?,?,?)")
          .run(row.id, row.kind, row.owner, row.revision, row.data, row.updatedAt);
      },
      remove: async (id, expected) => {
        if (get(id)?.revision !== expected) throw new HarnessError("conflict", 409);
        this.db.query("INSERT OR REPLACE INTO pending(id) VALUES(?)").run(id);
      },
    };
  }
  async readMany(kind: string, owner: string, ids: readonly string[]) {
    if (this.closed) throw new HarnessError("unavailable", 503);
    if (!ids.length) return [];
    return this.db
      .query<HarnessRecord, string[]>(
        "SELECT * FROM harness_records WHERE kind=? AND owner=? AND id IN (" + ids.map(() => "?").join(",") + ")",
      )
      .all(kind, owner, ...ids);
  }
  read(id: string) {
    if (this.closed) return Promise.reject(new HarnessError("unavailable", 503));
    return this.transactionPort().get(id);
  }
  list(kind: string, owner?: string, page?: HarnessRecordList) {
    if (this.closed) return Promise.reject(new HarnessError("unavailable", 503));
    return this.transactionPort().list(kind, owner, page);
  }
  private async acquire() {
    const until = performance.now() + 5000;
    for (;;) {
      try {
        this.writer.exec("BEGIN EXCLUSIVE");
        return;
      } catch (error) {
        if (!(error instanceof Error && "code" in error && error.code === "SQLITE_BUSY") || performance.now() >= until)
          throw error;
        await Bun.sleep(10);
      }
    }
  }
  private version() {
    return this.db.query<{ data_version: number }, []>("PRAGMA data_version").get()!.data_version;
  }
  private commit(version: number) {
    if (!this.db.query("SELECT 1 FROM pending LIMIT 1").get()) return;
    this.db
      .transaction(() => {
        if (this.version() !== version) throw new HarnessError("conflict", 409);
        this.db.exec(`DELETE FROM harness_records WHERE id IN (SELECT id FROM pending WHERE revision IS NULL);
        INSERT OR REPLACE INTO harness_records SELECT * FROM pending WHERE revision IS NOT NULL;`);
      })
      .immediate();
  }
  transaction<T>(work: (transaction: HarnessMetadataTransaction) => Promise<T>) {
    return this.serialize(async () => {
      const scope = new AbortController();
      await this.acquire();
      try {
        this.db.exec("DELETE FROM pending");
        const version = this.version();
        const value = await work(this.transactionPort(scope.signal));
        this.commit(version);
        return value;
      } finally {
        scope.abort();
        try {
          this.db.exec("DELETE FROM pending");
        } catch (error) {
          reportDiagnostic("harness/sqlite-pending", error);
        }
        try {
          this.writer.exec("ROLLBACK");
        } catch (error) {
          reportDiagnostic("harness/sqlite-writer", error);
          this.writer.close();
        }
      }
    });
  }
  async close() {
    this.closed = true;
    await this.tail;
    this.writer.close();
    this.db.close();
  }
}
