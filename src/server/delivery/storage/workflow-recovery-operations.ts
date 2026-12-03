import { randomUUID } from "node:crypto";
import type {
  JsonValue,
  WorkflowRecord,
  WorkflowRecoveryEvidence,
  WorkflowRecoveryReport,
  WorkflowResolution,
} from "../../../shared/delivery/workflow.js";
import {
  StorageSession,
  type StorageMode,
  type StorageTransaction,
  type StorageValue,
} from "../../../shared/storage/session.js";
import { digest } from "../digest.js";
import { DeliveryError } from "../errors.js";
import { workflowJson } from "./json.js";

type EvidenceRow = Omit<WorkflowRecoveryEvidence, "result" | "details"> & { result: string; details: string };
type Lease = { leaseFence: number; leaseUntil: number };
type SqlValue = string | number | null;
type Guard = () => StorageValue<void>;

interface RecoveryRecords {
  owned(owner: string, id: string): StorageValue<WorkflowRecord>;
  assertUnsealed(id: string): StorageValue<void>;
  resolutions(id: string): StorageValue<WorkflowResolution[]>;
  one<T>(sql: string, ...values: SqlValue[]): StorageValue<T | null>;
  all<T>(sql: string, ...values: SqlValue[]): StorageValue<T[]>;
  run(sql: string, ...values: SqlValue[]): StorageValue<unknown>;
}

function recoveryStatements(dialect: "sqlite" | "mysql") {
  const mysql = dialect === "mysql";
  const prefix = mysql ? "panda_force_" : "";
  const evidence = prefix + "publication_recovery_evidence";
  const jobs = prefix + "publication_jobs";
  const resolutions = prefix + "publication_resolutions";
  return {
    list: `SELECT id,stepId,actor,fingerprint,requestHash,stateToken,observedAt,expiresAt,status,result,details FROM ${evidence} WHERE jobId=? ORDER BY ${mysql ? "rowSequence" : "rowid"}`,
    lease: `SELECT leaseFence,leaseUntil FROM ${jobs} WHERE id=?`,
    record: `INSERT INTO ${evidence}(id,jobId,stepId,actor,fingerprint,requestHash,stateToken,observedAt,expiresAt,status,result,details) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`,
    adopt: `INSERT INTO ${resolutions}(stepId,evidenceId,actor,decidedAt,decision) VALUES(?,?,?,?,'adopt-existing')`,
    settle: `UPDATE ${jobs} SET phase=?,error=?,updatedAt=?,leaseFence=leaseFence+1,leaseUntil=0,nextRunAt=0 WHERE id=?`,
  };
}

function snapshot(record: WorkflowRecord, stepId: number, lease: Lease, now: () => number) {
  const step = record.steps.find((item) => item.id === stepId);
  if (lease.leaseUntil > now() || ["queued", "waiting", "prepared", "completed"].includes(record.phase))
    throw new DeliveryError("recoveryBusy", 409);
  if (!step || step.outcome !== "pending" || record.resolutions.some((item) => item.stepId === stepId))
    throw new DeliveryError("conflict", 409);
  const { plan, phase, updatedAt, steps, cancellation, resolutions, confirmations } = record;
  const stateToken = digest(
    workflowJson(
      { plan, phase, updatedAt, steps, cancellation, resolutions, confirmations, lease } as unknown as JsonValue,
      2 * 1024 * 1024,
    ),
  );
  return { record, step, stateToken };
}

function reportJson(report: WorkflowRecoveryReport) {
  const result = workflowJson(report.result, 32768);
  const details = workflowJson(report.details, 32768);
  if (
    !["match", "mismatch", "unavailable"].includes(report.status) ||
    (report.status === "match" && report.result === null)
  )
    throw new DeliveryError("invalidInput");
  return { result, details };
}

function adoptable(evidence: WorkflowRecoveryEvidence | undefined, owner: string, now: () => number) {
  if (!evidence || evidence.actor !== owner) throw new DeliveryError("notFound", 404);
  if (evidence.status !== "match") throw new DeliveryError("recoveryNotMatched", 409);
  if (evidence.expiresAt <= now()) throw new DeliveryError("recoveryExpired", 409);
  return evidence;
}

/** Recovery records verifiable decisions without restarting publication. */
export class WorkflowRecoveryOperations<M extends StorageMode> {
  private readonly reads: StorageSession<M>;
  private readonly writes: StorageSession<M>;
  private readonly sql: ReturnType<typeof recoveryStatements>;

  constructor(
    mode: M,
    dialect: "sqlite" | "mysql",
    private readonly rows: RecoveryRecords,
    transactions: { read: StorageTransaction<M>; write: StorageTransaction<M> },
    private readonly now: () => number,
  ) {
    this.reads = new StorageSession(mode, transactions.read, "publication recovery read");
    this.writes = new StorageSession(mode, transactions.write, "publication recovery write");
    this.sql = recoveryStatements(dialect);
  }

  list(job: string) {
    return this.reads.transaction<WorkflowRecoveryEvidence[]>(() =>
      this.reads.step(this.rows.all<EvidenceRow>(this.sql.list, job), (rows) =>
        rows.map((row) => ({ ...row, result: JSON.parse(row.result), details: JSON.parse(row.details) })),
      ),
    );
  }

  capture(owner: string, id: string, stepId: number) {
    return this.reads.transaction<ReturnType<typeof snapshot>>(() => {
      if (!Number.isSafeInteger(stepId) || stepId <= 0) throw new DeliveryError("invalidInput");
      return this.reads.step(this.rows.owned(owner, id), (record) =>
        this.reads.step(this.rows.assertUnsealed(id), () =>
          this.reads.step(this.rows.one<Lease>(this.sql.lease, id), (lease) =>
            snapshot(record, stepId, lease!, this.now),
          ),
        ),
      );
    });
  }

  record(
    owner: string,
    id: string,
    stepId: number,
    token: string,
    report: WorkflowRecoveryReport,
    authorize: Guard = () => {},
  ) {
    return this.writes.run<WorkflowRecoveryEvidence>(() => {
      const body = reportJson(report);
      return this.writes.transaction<WorkflowRecoveryEvidence>(() =>
        this.writes.step(this.writes.run<void>(authorize), () =>
          this.writes.step(this.capture(owner, id, stepId), (current) => {
            if (current.stateToken !== token) throw new DeliveryError("recoveryChanged", 409);
            return this.writes.step(this.list(id), (evidence) => {
              if (evidence.length >= 100) throw new DeliveryError("historyFull", 507);
              return this.appendEvidence(owner, id, token, current, report.status, body);
            });
          }),
        ),
      );
    });
  }

  private appendEvidence(
    owner: string,
    id: string,
    token: string,
    current: ReturnType<typeof snapshot>,
    status: WorkflowRecoveryReport["status"],
    body: ReturnType<typeof reportJson>,
  ) {
    const evidenceId = randomUUID();
    return this.writes.step(
      this.rows.run(
        this.sql.record,
        evidenceId,
        id,
        current.step.id,
        owner,
        current.record.plan.fingerprint,
        current.step.requestHash,
        token,
        this.now(),
        this.now() + 600000,
        status,
        body.result,
        body.details,
      ),
      () => this.writes.step(this.list(id), (rows) => rows.find((item) => item.id === evidenceId)!),
    );
  }

  adopt(owner: string, id: string, evidenceId: string, authorize: Guard) {
    return this.writes.transaction<WorkflowResolution>(() =>
      this.writes.step(this.rows.owned(owner, id), () =>
        this.writes.step(this.writes.run<void>(authorize), () =>
          this.writes.step(this.rows.resolutions(id), (resolutions) => {
            const previous = resolutions.find((item) => item.evidenceId === evidenceId);
            if (previous) return previous;
            return this.writes.step(this.list(id), (evidence) =>
              this.adoptEvidence(
                owner,
                id,
                adoptable(
                  evidence.find((item) => item.id === evidenceId),
                  owner,
                  this.now,
                ),
              ),
            );
          }),
        ),
      ),
    );
  }

  private adoptEvidence(owner: string, id: string, evidence: WorkflowRecoveryEvidence) {
    return this.writes.step(this.capture(owner, id, evidence.stepId), (current) => {
      if (
        current.stateToken !== evidence.stateToken ||
        current.step.requestHash !== evidence.requestHash ||
        current.record.plan.fingerprint !== evidence.fingerprint
      )
        throw new DeliveryError("recoveryChanged", 409);
      return this.writes.step(this.rows.run(this.sql.adopt, evidence.stepId, evidence.id, owner, this.now()), () =>
        this.settleResolution(id, current, evidence.stepId),
      );
    });
  }

  private settleResolution(id: string, current: ReturnType<typeof snapshot>, stepId: number) {
    return this.writes.step(this.rows.resolutions(id), (resolutions) => {
      const resolved = new Set(resolutions.map((item) => item.stepId));
      const pending = current.record.steps.some((item) => item.outcome === "pending" && !resolved.has(item.id));
      const phase = pending ? "needsAttention" : current.record.cancellation ? "cancelled" : "failed";
      // Adoption does not queue a fresh provider write.
      return this.writes.step(
        this.rows.run(this.sql.settle, phase, pending ? "outcomeUnknown" : null, this.now(), id),
        () => this.writes.step(this.rows.resolutions(id), (updated) => updated.find((item) => item.stepId === stepId)!),
      );
    });
  }
}
