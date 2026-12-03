import { randomUUID } from "node:crypto";
import {
  StorageSession,
  type StorageMode,
  type StorageTransaction,
  type StorageValue,
} from "../../../shared/storage/session.js";
import { auditGeneration, type AuditOutcome, type AuditReport, type AuditTicket } from "../audit/contracts.js";
import type { SearchJobRow } from "../state.js";

interface AuditQueueRow {
  generation: string;
  token: string | null;
  leaseUntil: number;
  nextAt: number;
  attempts: number;
}

interface AuditReportRow {
  generation: string;
  report: string;
}

type SqlValue = string | number | null;
interface AuditRows {
  one<T>(sql: string, ...values: SqlValue[]): StorageValue<T | null>;
  run(sql: string, ...values: SqlValue[]): StorageValue<unknown>;
}

interface AuditTransactions<M extends StorageMode> {
  read: StorageTransaction<M>;
  write: StorageTransaction<M>;
}

type AuditRepair<M extends StorageMode> = () => M extends "sync" ? boolean : StorageValue<boolean>;
type AuditDecision = { outcome: AuditOutcome; repairQueued: boolean };

function superseded(input: AuditOutcome): AuditOutcome {
  return { status: "superseded", count: input.count, checks: input.checks, action: "none" };
}

function auditBackoff(status: AuditOutcome["status"], repairQueued: boolean, previous: number) {
  const failed = status === "unavailable" || status === "forbidden" || repairQueued;
  const attempts = failed ? Math.min(16, previous + 1) : status === "healthy" ? 0 : previous;
  let delay = 300000;
  if (status === "superseded") delay = 5000;
  else if (status === "forbidden") delay = 1800000;
  else if (failed) delay = Math.min(1800000, 30000 * 2 ** Math.min(attempts - 1, 6));
  else if (status === "partial") delay = 900000;
  return { attempts, delay };
}

function auditStatements(mysql: boolean) {
  const prefix = mysql ? "panda_force_" : "";
  const key = mysql ? "`key`" : "key";
  const scopes = prefix + "search_scopes";
  const sources = prefix + "search_sources";
  const queue = prefix + "search_audit_queue";
  const reports = prefix + "search_audit_reports";
  const match = mysql ? "<=>" : "IS";
  const recent = `SELECT id FROM ${reports} WHERE ${key}=? ORDER BY id DESC LIMIT 8`;
  return {
    queue: `SELECT * FROM ${queue} WHERE ${key}=?`,
    current: `SELECT 1 FROM ${scopes} s JOIN ${sources} p ON p.id=s.source WHERE s.${key}=? AND s.active ${match} ? AND s.revision=? AND s.requested=? AND p.revision=? AND s.state IN ('ready','failed')`,
    claim: `INSERT INTO ${queue}(${key},generation,token,leaseUntil,nextAt,attempts) VALUES(?,?,?,?,?,0) ${
      mysql
        ? "ON DUPLICATE KEY UPDATE attempts=CASE WHEN generation=VALUES(generation) THEN attempts ELSE 0 END,generation=VALUES(generation),token=VALUES(token),leaseUntil=VALUES(leaseUntil),nextAt=VALUES(nextAt)"
        : "ON CONFLICT(key) DO UPDATE SET generation=excluded.generation,token=excluded.token,leaseUntil=excluded.leaseUntil,nextAt=excluded.nextAt,attempts=CASE WHEN generation=excluded.generation THEN attempts ELSE 0 END"
    }`,
    request: `INSERT INTO ${queue}(${key},generation,token,leaseUntil,nextAt,attempts) VALUES(?,?,NULL,0,0,0) ${
      mysql
        ? "ON DUPLICATE KEY UPDATE attempts=CASE WHEN generation=VALUES(generation) THEN attempts ELSE 0 END,generation=VALUES(generation),token=NULL,leaseUntil=0,nextAt=0"
        : "ON CONFLICT(key) DO UPDATE SET generation=excluded.generation,token=NULL,leaseUntil=0,nextAt=0,attempts=CASE WHEN generation=excluded.generation THEN attempts ELSE 0 END"
    }`,
    report: `INSERT INTO ${reports}(${key},generation,checkedAt,report) VALUES(?,?,?,?)`,
    schedule: `UPDATE ${queue} SET token=NULL,leaseUntil=0,nextAt=?,attempts=? WHERE ${key}=? AND token=?`,
    trim: `DELETE FROM ${reports} WHERE ${key}=? AND id NOT IN (${mysql ? `SELECT id FROM (${recent}) retained_reports` : recent})`,
    latest: `SELECT generation,report FROM ${reports} WHERE ${key}=? ORDER BY id DESC LIMIT 1`,
  };
}

/** Lease admission, retry scheduling and report retention share a policy inside each backend's transaction. */
export class SearchAuditLedger<M extends StorageMode> {
  private readonly reads: StorageSession<M>;
  private readonly writes: StorageSession<M>;
  private readonly sql: ReturnType<typeof auditStatements>;

  constructor(
    mode: M,
    private readonly rows: AuditRows,
    transactions: AuditTransactions<M>,
    private readonly now: () => number,
  ) {
    this.reads = new StorageSession(mode, transactions.read, "search audit read");
    this.writes = new StorageSession(mode, transactions.write, "search audit write");
    this.sql = auditStatements(mode === "async");
  }

  private queue(key: string) {
    return this.rows.one<AuditQueueRow>(this.sql.queue, key);
  }

  private current(row: SearchJobRow, sourceRevision: number) {
    return this.rows.one(this.sql.current, row.key, row.active, row.revision, row.requested, sourceRevision);
  }

  claim(row: SearchJobRow, sourceRevision: number) {
    return this.writes.transaction(() =>
      this.writes.step(this.current(row, sourceRevision), (current) => {
        if (!current) return null;
        const generation = auditGeneration(row, sourceRevision);
        return this.writes.step(this.queue(row.key), (old) => {
          const now = this.now();
          if (old?.token && old.leaseUntil > now) return null;
          if (old?.generation === generation && old.nextAt > now) return null;
          const token = randomUUID();
          return this.writes.step(this.rows.run(this.sql.claim, row.key, generation, token, now + 120000, now), () => ({
            key: row.key,
            generation,
            token,
            row,
            sourceRevision,
          }));
        });
      }),
    );
  }

  finish(ticket: AuditTicket, input: AuditOutcome, repair: AuditRepair<M>) {
    return this.writes.transaction(() =>
      this.writes.step(this.queue(ticket.key), (queue) => {
        const now = this.now();
        if (!queue || queue.token !== ticket.token || queue.generation !== ticket.generation || queue.leaseUntil <= now)
          return false;
        return this.writes.step(this.decide(ticket, input, repair), (decision) =>
          this.writeReport(ticket, decision, now, queue.attempts),
        );
      }),
    );
  }

  private decide(ticket: AuditTicket, input: AuditOutcome, repair: AuditRepair<M>): StorageValue<AuditDecision> {
    const outcome = { ...input };
    return this.writes.step(this.current(ticket.row, ticket.sourceRevision), (current) => {
      if (!current) return { outcome: superseded(input), repairQueued: false };
      if (input.action !== "rebuild") return { outcome, repairQueued: false };
      return this.writes.step(repair(), (repairQueued) => ({
        outcome: repairQueued ? outcome : { ...input, status: "superseded", action: "none" },
        repairQueued,
      }));
    });
  }

  private writeReport(ticket: AuditTicket, { outcome, repairQueued }: AuditDecision, now: number, previous: number) {
    const { attempts, delay } = auditBackoff(outcome.status, repairQueued, previous);
    const report: AuditReport = { ...outcome, generation: ticket.generation, checkedAt: now, repairQueued };
    const writes: [statement: string, ...values: SqlValue[]][] = [
      [this.sql.report, ticket.key, ticket.generation, now, JSON.stringify(report)],
      [this.sql.schedule, now + delay, attempts, ticket.key, ticket.token],
      [this.sql.trim, ticket.key, ticket.key],
    ];
    return this.writes.step(
      this.writes.sequence(writes, ([sql, ...values]) => this.rows.run(sql, ...values)),
      () => true,
    );
  }

  request(row: SearchJobRow, sourceRevision: number) {
    return this.writes.transaction(() =>
      this.writes.step(this.current(row, sourceRevision), (current) => {
        if (!current) return false;
        return this.writes.step(this.queue(row.key), (old) => {
          if (old?.token && old.leaseUntil > this.now()) return true;
          return this.writes.step(
            this.rows.run(this.sql.request, row.key, auditGeneration(row, sourceRevision)),
            () => true,
          );
        });
      }),
    );
  }

  view(row: SearchJobRow | null, sourceRevision: number) {
    return this.reads.transaction(() =>
      this.reads.step(row ? this.rows.one<AuditReportRow>(this.sql.latest, row.key) : null, (stored) =>
        this.reads.step(row ? this.queue(row.key) : null, (queue) => {
          const generation = row ? auditGeneration(row, sourceRevision) : null;
          return {
            current: !!row && stored?.generation === generation,
            running: !!queue?.token && queue.leaseUntil > this.now(),
            queued: !!queue && !queue.token && queue.nextAt === 0,
            nextAt: row && queue?.generation === generation ? queue.nextAt : 0,
            latest: stored ? (JSON.parse(stored.report) as AuditReport) : null,
          };
        }),
      ),
    );
  }
}
