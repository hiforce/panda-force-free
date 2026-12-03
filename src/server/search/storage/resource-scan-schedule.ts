import { randomUUID } from "node:crypto";
import { SearchError } from "../../../shared/search/contracts.js";
import type { SearchResourceInventoryView, SearchResourceSummary } from "../../../shared/search/resource-inventory.js";
import {
  StorageSession,
  type StorageMode,
  type StorageTransaction,
  type StorageValue,
} from "../../../shared/storage/session.js";
import type { IndexResourceCursor, IndexResourceObservation } from "../resources/inventory.js";
import type { ResourceScanTicket } from "../resources/scan-contracts.js";
import { validateResourceScanBatch } from "./resource-scan-batch-workflow.js";
import {
  emptyResourceSummary,
  initialResourceCursor,
  resourceScanCursor,
  resourceScanPrevious,
  type ResourceScanRow,
} from "./resource-scan-values.js";

export const resourceScanLeaseMs = 120000;
export const activeResourceScanLease = "storage=? AND epoch=? AND token=? AND state='running' AND leaseUntil>?";

const storageId = /^[a-f0-9]{64}$/;
const operationId = /^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
type Values = (string | number | null)[];
type ScanFailure = NonNullable<SearchResourceInventoryView["failure"]>;

interface NativeScanSchedule {
  get(statement: string, ...values: Values): StorageValue<unknown>;
  run(statement: string, ...values: Values): StorageValue<unknown>;
  recovery: {
    read(storage: string): StorageValue<ResourceScanRow | null>;
    nextEpoch(storage: string, old: number): StorageValue<number>;
    summary(row: ResourceScanRow): StorageValue<SearchResourceSummary>;
  };
  connection(storage: string, epoch: number): StorageValue<string | null>;
  selectConnection(storage: string, epoch: number, connection: string): StorageValue<unknown>;
  renew(ticket: ResourceScanTicket): StorageValue<boolean>;
  finish(
    ticket: ResourceScanTicket,
    next: IndexResourceCursor,
    observations: IndexResourceObservation[],
  ): StorageValue<boolean>;
}

function scheduleStatements(dialect: "sqlite" | "mysql") {
  const mysql = dialect === "mysql";
  const prefix = mysql ? "panda_force_" : "";
  const scans = prefix + "search_resource_scans";
  const requests = prefix + "search_resource_requests";
  const recent = `SELECT operation FROM ${requests} WHERE storage=? ORDER BY createdAt DESC,operation DESC LIMIT 128`;
  const queue = mysql
    ? "ON DUPLICATE KEY UPDATE epoch=VALUES(epoch),state='queued',token=NULL,leaseUntil=0,nextAt=VALUES(nextAt),`cursor`=VALUES(`cursor`),batches=0,startedAt=NULL,checkedAt=NULL,completedAt=NULL,attempts=0,failure=NULL,previous=VALUES(previous),summary=VALUES(summary)"
    : "ON CONFLICT(storage) DO UPDATE SET epoch=excluded.epoch,state='queued',token=NULL,leaseUntil=0,nextAt=excluded.nextAt,cursor=excluded.cursor,batches=0,startedAt=NULL,checkedAt=NULL,completedAt=NULL,attempts=0,failure=NULL,previous=excluded.previous,summary=excluded.summary";
  return {
    queued: `INSERT INTO ${scans} VALUES(?,?,'queued',NULL,0,?,?,0,NULL,NULL,NULL,0,NULL,?,?) ${queue}`,
    receipt: `SELECT 1 FROM ${requests} WHERE storage=? AND operation=?`,
    retry: `UPDATE ${scans} SET state='queued',token=NULL,leaseUntil=0,nextAt=?,attempts=0,failure=NULL WHERE storage=?`,
    remember: `INSERT INTO ${requests} VALUES(?,?,?,?)`,
    prune: `DELETE FROM ${requests} WHERE storage=? AND operation NOT IN (${mysql ? `SELECT operation FROM (${recent}) retained_requests` : recent})`,
    claim: `UPDATE ${scans} SET state='running',token=?,leaseUntil=?,startedAt=COALESCE(startedAt,?),failure=NULL WHERE storage=?`,
    fail: `UPDATE ${scans} SET state='failed',token=NULL,leaseUntil=0,nextAt=?,attempts=?,failure=? WHERE storage=?`,
  };
}

/** A storage scan advances only within its native write transaction. Reads can repair invalid checkpoints. */
export class ResourceScanSchedule<M extends StorageMode> {
  private readonly reads: StorageSession<M>;
  private readonly writes: StorageSession<M>;
  private readonly sql: ReturnType<typeof scheduleStatements>;

  constructor(
    mode: M,
    dialect: "sqlite" | "mysql",
    private readonly native: NativeScanSchedule,
    transactions: { read: StorageTransaction<M>; write: StorageTransaction<M> },
    private readonly now: () => number,
  ) {
    this.sql = scheduleStatements(dialect);
    this.reads = new StorageSession(mode, transactions.read, "scan schedule");
    this.writes = new StorageSession(mode, transactions.write, "scan schedule");
  }

  private begin(storage: string, old: ResourceScanRow | null): StorageValue<ResourceScanRow> {
    if (
      !storageId.test(storage) ||
      (old && (!Number.isSafeInteger(old.epoch) || old.epoch < 1 || old.epoch >= Number.MAX_SAFE_INTEGER))
    )
      throw new SearchError("configuration", 409);
    const previous =
      old?.completedAt !== null && old?.completedAt !== undefined
        ? this.writes.step(this.native.recovery.summary(old), (summary) =>
            JSON.stringify({ completedAt: old.completedAt, summary }),
          )
        : (old?.previous ?? null);
    return this.writes.step(previous, (prior) =>
      this.writes.step(old ? this.native.recovery.nextEpoch(storage, old.epoch) : 1, (epoch) =>
        this.writes.step(
          this.native.run(
            this.sql.queued,
            storage,
            epoch,
            this.now(),
            initialResourceCursor,
            prior,
            JSON.stringify(emptyResourceSummary()),
          ),
          () => this.writes.step(this.native.recovery.read(storage), (row) => row!),
        ),
      ),
    );
  }

  private requestedCycle(storage: string, row: ResourceScanRow | null): StorageValue<ResourceScanRow> {
    if (!row || row.completedAt !== null) return this.begin(storage, row);
    if (row.state !== "failed") return row;
    return this.writes.step(this.native.run(this.sql.retry, this.now(), storage), () => row);
  }

  request(storage: string, operation: string, connection?: string) {
    return this.reads.transaction<void>(() => {
      if (!storageId.test(storage) || !operationId.test(operation)) throw new SearchError("invalidInput");
      return this.writes.transaction<void>(() =>
        this.writes.step(this.native.get(this.sql.receipt, storage, operation), (receipt) => {
          if (receipt) return;
          return this.writes.step(this.native.recovery.read(storage), (row) =>
            this.writes.step(this.requestedCycle(storage, row), ({ epoch }) => {
              const selection =
                connection === undefined ? undefined : this.native.selectConnection(storage, epoch, connection);
              return this.writes.step(selection, () =>
                this.writes.step(this.native.run(this.sql.remember, storage, operation, epoch, this.now()), () =>
                  this.writes.step(this.native.run(this.sql.prune, storage, storage), () => undefined),
                ),
              );
            }),
          );
        }),
      );
    });
  }

  connection(storage: string) {
    return this.reads.transaction<string | null>(() =>
      this.reads.step(this.native.recovery.read(storage), (row) =>
        row ? this.native.connection(storage, row.epoch) : null,
      ),
    );
  }

  claim(storage: string, automatic: boolean) {
    return this.writes.transaction<ResourceScanTicket | null>(() =>
      this.writes.step(this.native.recovery.read(storage), (stored) => {
        if (!stored && !automatic) return null;
        return this.writes.step(stored ?? this.begin(storage, null), (row) => {
          const now = this.now();
          if ((row.token && row.leaseUntil > now) || row.nextAt > now) return null;
          if (row.completedAt !== null && !automatic) return null;
          const cycle = row.completedAt !== null ? this.begin(storage, row) : row;
          return this.writes.step(cycle, (current) => this.start(storage, current, now));
        });
      }),
    );
  }

  private start(storage: string, row: ResourceScanRow, now: number): StorageValue<ResourceScanTicket | null> {
    if (row.state === "failed" && row.attempts >= 3) return null;
    const cursor = resourceScanCursor(row.cursor);
    const token = randomUUID();
    return this.writes.step(this.native.run(this.sql.claim, token, now + resourceScanLeaseMs, now, storage), () => ({
      storage,
      epoch: row.epoch,
      token,
      cursor,
    }));
  }

  heartbeat(ticket: ResourceScanTicket) {
    return this.reads.transaction<boolean>(() => this.native.renew(ticket));
  }

  finish(ticket: ResourceScanTicket, next: IndexResourceCursor, observations: IndexResourceObservation[]) {
    return this.reads.transaction<boolean>(() => {
      validateResourceScanBatch(next, observations);
      return this.native.finish(ticket, next, observations);
    });
  }

  fail(ticket: ResourceScanTicket, code: ScanFailure) {
    return this.writes.transaction<void>(() =>
      this.writes.step(this.native.recovery.read(ticket.storage), (row) => {
        if (!row || row.epoch !== ticket.epoch || row.token !== ticket.token || row.leaseUntil <= this.now()) return;
        const attempts = Math.min(16, row.attempts + 1);
        const delay = code === "forbidden" ? 1800000 : Math.min(1800000, 30000 * 2 ** Math.min(attempts - 1, 6));
        return this.writes.step(
          this.native.run(this.sql.fail, this.now() + delay, attempts, code, row.storage),
          () => undefined,
        );
      }),
    );
  }

  view(storage: string, automatic: boolean) {
    return this.reads.transaction<SearchResourceInventoryView>(() =>
      this.reads.step(this.native.recovery.read(storage), (row) => {
        if (!row)
          return {
            state: "idle",
            automatic,
            batches: 0,
            startedAt: null,
            checkedAt: null,
            completedAt: null,
            nextAt: null,
            failure: null,
            summary: emptyResourceSummary(),
            previous: null,
          };
        const state = row.state === "running" && row.leaseUntil <= this.now() ? "queued" : row.state;
        return this.reads.step(this.native.recovery.summary(row), (summary) => ({
          state,
          automatic,
          batches: row.batches,
          startedAt: row.startedAt,
          checkedAt: row.checkedAt,
          completedAt: row.completedAt,
          nextAt:
            (row.completedAt === null && row.state === "failed" && row.attempts >= 3) ||
            (row.completedAt !== null && !automatic)
              ? null
              : row.nextAt,
          failure: row.failure,
          summary,
          previous: resourceScanPrevious(row.previous),
        }));
      }),
    );
  }
}
