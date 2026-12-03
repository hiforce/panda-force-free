import type { JsonValue, WorkflowPlan, WorkflowRecord, WorkflowStep } from "../../../shared/delivery/workflow.js";
import {
  StorageSession,
  type StorageMode,
  type StorageResult,
  type StorageTransaction,
  type StorageValue,
} from "../../../shared/storage/session.js";
import { digest } from "../digest.js";
import { DeliveryError } from "../errors.js";
import type { WorkflowCompletion, WorkflowInput } from "../workflow-storage-port.js";
import { workflowJson } from "./json.js";
import type { PublicationLease } from "./lease-contract.js";
import { workflowPlanInput } from "./workflow-plan-read.js";

type SqlValue = string | number | null;
type QueueAuthorization = (plan: WorkflowPlan) => StorageValue<void>;
type QueueState = { record: WorkflowRecord; ready: boolean };

interface WorkflowRecords<M extends StorageMode> {
  one<T>(sql: string, ...values: SqlValue[]): StorageResult<M, T | null>;
  run(sql: string, ...values: SqlValue[]): StorageResult<M, unknown>;
  get(id: string): StorageResult<M, WorkflowRecord>;
  owned(owner: string, id: string): StorageResult<M, WorkflowRecord>;
  guard<T>(lease: PublicationLease, work: () => StorageResult<M, T>): StorageResult<M, T>;
  cancellation(id: string): StorageResult<M, WorkflowRecord["cancellation"]>;
  assertContinuing(id: string): StorageResult<M, void>;
  allowRetry(id: string): StorageResult<M, void>;
  effectiveSteps(id: string): StorageResult<M, WorkflowStep[]>;
}

interface WorkflowOperationScopes<M extends StorageMode> {
  read: StorageTransaction<M>;
  write: StorageTransaction<M>;
}

const planLimit = 1024 * 1024;

export function assertWorkflowKind(kind: string) {
  if (!/^[a-z][a-z0-9.-]{0,63}$/.test(kind) || kind === "site") throw new DeliveryError("invalidInput");
}

function workflowStatements(mode: StorageMode) {
  const prefix = mode === "async" ? "panda_force_" : "";
  const plans = prefix + "publication_plans";
  const jobs = prefix + "publication_jobs";
  const confirmations = prefix + "publication_confirmations";
  return {
    byId: `SELECT id,request FROM ${plans} WHERE id=?`,
    byIdentity: `SELECT id FROM ${plans} WHERE kind=? AND ownerId=? AND identity=?`,
    count: `SELECT count(*) AS n FROM ${plans}`,
    prepare: `INSERT INTO ${plans}(id,ownerId,spaceId,connectionId,record,request,artifactHash,kind,identity,sourceProjectId) VALUES(?,?,?,?,?,?,NULL,?,?,?)`,
    job: `INSERT INTO ${jobs}(id,phase,updatedAt) VALUES(?,'prepared',?)`,
    confirm: `INSERT INTO ${confirmations}(jobId,actor,fingerprint,createdAt,resume,details) VALUES(?,?,?,?,?,?)`,
    queue: `UPDATE ${jobs} SET phase='queued',error=NULL,updatedAt=? WHERE id=?`,
    finish: `UPDATE ${jobs} SET phase=?,receipt=?,error=?,updatedAt=?,leaseUntil=0 WHERE id=?`,
    wait: `UPDATE ${jobs} SET phase='waiting',nextRunAt=?,error=NULL,updatedAt=?,leaseUntil=0 WHERE id=?`,
  };
}

function prepareFingerprint(owner: string, identity: string, input: WorkflowInput) {
  if (!/^[a-f0-9]{64}$/.test(identity)) throw new DeliveryError("invalidInput");
  if (
    input.sourceProjectId !== undefined &&
    (input.sourceProjectId !== input.projectId || !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/.test(input.sourceProjectId))
  )
    throw new DeliveryError("invalidInput");
  const parts = [owner, input.id, input.projectId, input.spaceId, input.connectionId];
  if (parts.some((part) => typeof part !== "string" || !part || part.length > 200 || /\p{Cc}/u.test(part)))
    throw new DeliveryError("invalidInput");
  return digest(workflowJson(input, planLimit));
}

function settleWorkflow(
  steps: readonly WorkflowStep[],
  cancellation: WorkflowRecord["cancellation"],
  phase: WorkflowCompletion,
  error: string | null,
) {
  if (cancellation && phase !== "completed") {
    if (!steps.some((step) => step.outcome === "pending")) return { phase: "cancelled", error: null };
    return { phase: "needsAttention", error: !error || error === "cancelled" ? "outcomeUnknown" : error };
  }
  if (phase === "cancelled") throw new DeliveryError("conflict", 409);
  const settled = (step: WorkflowStep) =>
    step.outcome === "succeeded" ||
    (step.outcome === "rejected" &&
      step.replacedBy !== null &&
      steps.some(
        (replacement) =>
          replacement.id === step.replacedBy &&
          replacement.id > step.id &&
          replacement.operation === step.operation &&
          replacement.outcome === "succeeded",
      ));
  if (
    phase === "completed" &&
    [...new Map(steps.map((step) => [step.key, step])).values()].some((step) => !settled(step))
  )
    throw new DeliveryError("outcomeUnknown", 409);
  return { phase, error };
}

/** Publication transitions share admission and settlement rules while each store supplies its own transaction and lease. */
export class WorkflowOperations<M extends StorageMode> {
  private readonly reads: StorageSession<M>;
  private readonly writes: StorageSession<M>;
  private readonly sql: ReturnType<typeof workflowStatements>;

  constructor(
    mode: M,
    private readonly rows: WorkflowRecords<M>,
    scopes: WorkflowOperationScopes<M>,
    private readonly kind: string,
    private readonly now: () => number,
  ) {
    this.reads = new StorageSession(mode, scopes.read, "publication workflow read");
    this.writes = new StorageSession(mode, scopes.write, "publication workflow write");
    this.sql = workflowStatements(mode);
  }

  prepare(owner: string, identity: string, input: WorkflowInput) {
    return this.writes.run<WorkflowRecord>(() => {
      const fingerprint = prepareFingerprint(owner, identity, input);
      return this.writes.transaction<WorkflowRecord>(() =>
        this.writes.step(this.rows.one<{ id: string; request: string }>(this.sql.byId, input.id), (byId) => {
          if (!byId) return this.findIdentity(owner, identity, input, fingerprint);
          return this.writes.step(this.rows.owned(owner, byId.id), (previous) => {
            if (byId.request !== fingerprint) throw new DeliveryError("conflict", 409);
            return previous;
          });
        }),
      );
    });
  }

  private findIdentity(owner: string, identity: string, input: WorkflowInput, fingerprint: string) {
    return this.writes.step(
      this.rows.one<{ id: string }>(this.sql.byIdentity, this.kind, owner, identity),
      (byIdentity) => {
        if (!byIdentity) return this.insert(owner, identity, input, fingerprint);
        return this.writes.step(this.rows.owned(owner, byIdentity.id), (previous) => {
          const previousInput = { ...workflowPlanInput(previous.plan), id: input.id };
          if (digest(workflowJson(previousInput, planLimit)) !== fingerprint) throw new DeliveryError("conflict", 409);
          return previous;
        });
      },
    );
  }

  private insert(owner: string, identity: string, input: WorkflowInput, fingerprint: string) {
    return this.writes.step(this.rows.one<{ n: number }>(this.sql.count), (count) => {
      if (count!.n >= 1000) throw new DeliveryError("historyFull", 507);
      const plan: WorkflowPlan = {
        ...input,
        kind: this.kind,
        fingerprint,
        createdAt: this.now(),
        expiresAt: this.now() + 86400000,
      };
      return this.writes.step(
        this.rows.run(
          this.sql.prepare,
          plan.id,
          owner,
          plan.spaceId,
          plan.connectionId,
          JSON.stringify(plan),
          fingerprint,
          this.kind,
          identity,
          plan.sourceProjectId ?? null,
        ),
        () => this.writes.step(this.rows.run(this.sql.job, plan.id, this.now()), () => this.rows.get(plan.id)),
      );
    });
  }

  /** Queue preflight itself is repeated under the write lock. */
  queueState(owner: string, id: string, fingerprint: string, resume: boolean) {
    return this.reads.transaction<QueueState>(() =>
      this.reads.step(this.rows.owned(owner, id), (record) => {
        if (record.plan.fingerprint !== fingerprint) throw new DeliveryError("conflict", 409);
        return this.reads.step(this.rows.assertContinuing(id), () => {
          if (["queued", "running", "waiting", "completed"].includes(record.phase)) return { record, ready: false };
          if (record.phase !== "prepared" && !(resume && record.phase === "failed"))
            throw new DeliveryError("conflict", 409);
          if (record.plan.expiresAt <= this.now()) throw new DeliveryError("planExpired", 409);
          return { record, ready: true };
        });
      }),
    );
  }

  queue(
    owner: string,
    id: string,
    fingerprint: string,
    authorize: QueueAuthorization,
    resume: boolean,
    confirmation: JsonValue,
  ) {
    return this.writes.run<WorkflowRecord>(() => {
      const details = workflowJson(confirmation, 8192);
      return this.writes.transaction<WorkflowRecord>(() =>
        this.writes.step(this.queueState(owner, id, fingerprint, resume), ({ record, ready }) => {
          if (!ready) return record;
          return this.writes.step(
            this.writes.run<void>(() => authorize(record.plan)),
            () =>
              this.writes.step(resume ? this.rows.allowRetry(id) : undefined, () =>
                this.confirm(owner, id, fingerprint, resume, details),
              ),
          );
        }),
      );
    });
  }

  private confirm(owner: string, id: string, fingerprint: string, resume: boolean, details: string) {
    return this.writes.step(
      this.rows.run(this.sql.confirm, id, owner, fingerprint, this.now(), Number(resume), details),
      () => this.writes.step(this.rows.run(this.sql.queue, this.now(), id), () => this.rows.get(id)),
    );
  }

  finish(lease: PublicationLease, phase: WorkflowCompletion, receipt: JsonValue, error: string | null) {
    return this.writes.run<WorkflowRecord>(() => {
      const payload = workflowJson(receipt, 128 * 1024);
      if (error && !/^[a-z][a-zA-Z0-9]{0,80}$/.test(error)) throw new DeliveryError("invalidInput");
      return this.rows.guard(lease, () =>
        this.writes.run<WorkflowRecord>(() =>
          this.writes.step(this.rows.effectiveSteps(lease.id), (steps) =>
            this.writes.step(this.rows.cancellation(lease.id), (cancellation) => {
              const result = settleWorkflow(steps, cancellation, phase, error);
              return this.writes.step(
                this.rows.run(this.sql.finish, result.phase, payload, result.error, this.now(), lease.id),
                () => this.rows.get(lease.id),
              );
            }),
          ),
        ),
      );
    });
  }

  wait(lease: PublicationLease, until: number) {
    return this.rows.guard(lease, () =>
      this.writes.run<WorkflowRecord>(() =>
        this.writes.step(this.rows.assertContinuing(lease.id), () => this.defer(lease.id, until)),
      ),
    );
  }

  private defer(id: string, until: number) {
    if (!Number.isSafeInteger(until) || until <= this.now() || until > this.now() + 3600000)
      throw new DeliveryError("invalidInput");
    return this.writes.step(this.rows.effectiveSteps(id), (steps) => {
      if (steps.some((step) => step.outcome === "pending")) throw new DeliveryError("outcomeUnknown", 409);
      return this.writes.step(this.rows.get(id), ({ plan }) => {
        if (until >= plan.expiresAt) throw new DeliveryError("planExpired", 409);
        return this.writes.step(this.rows.run(this.sql.wait, until, this.now(), id), () => this.rows.get(id));
      });
    });
  }
}
