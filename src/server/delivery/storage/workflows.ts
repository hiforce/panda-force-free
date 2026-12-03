import { sqliteReadQueries, type ReadQueries } from "../../database/read-queries.js";
import type { WorkflowPersistence, WorkflowCompletion, WorkflowInput } from "../workflow-storage-port.js";
import type { Database } from "bun:sqlite";
import type { WorkflowPlan, WorkflowRecord, JsonValue } from "../../../shared/delivery/workflow.js";
import { DeliveryError } from "../errors.js";
import { initializePublicationSchema } from "./schema.js";
import { PublicationLeases, type PublicationLease } from "./leases.js";
import { WorkflowSteps } from "./workflow-steps.js";
import { WorkflowObservations } from "./workflow-observations.js";
import { WorkflowCancellations } from "./workflow-cancellations.js";
import { WorkflowRecovery } from "./workflow-recovery.js";
import { workflowResolutions } from "./workflow-resolutions.js";
import {
  completeWorkflowRecord,
  readWorkflowConfirmation,
  readWorkflowJob,
  type WorkflowConfirmationRow,
  type WorkflowRecordRow,
} from "./workflow-plan-read.js";
import { readWorkflowLineage } from "./workflow-lineage-read.js";
import { WorkflowLineageRepository } from "./workflow-lineage.js";

import { assertWorkflowKind, WorkflowOperations } from "./workflow-operations.js";

/** Typed workflow facades own payload validation. This store owns durable state, identity and execution leases. */
export class WorkflowRepository implements WorkflowPersistence {
  readonly leases: PublicationLeases;
  readonly steps: WorkflowSteps;
  readonly observations: WorkflowObservations;
  readonly lineage: WorkflowLineageRepository;
  readonly recovery: WorkflowRecovery;
  readonly cancellations: WorkflowCancellations;
  private readonly operations: WorkflowOperations<"sync">;
  private readonly reads: ReadQueries;
  constructor(
    private db: Database,
    readonly kind: string,
    now = Date.now,
  ) {
    assertWorkflowKind(kind);
    initializePublicationSchema(db);
    this.reads = sqliteReadQueries(db);
    this.leases = new PublicationLeases(db, now, kind);
    this.steps = new WorkflowSteps(db, this.leases, now);
    this.observations = new WorkflowObservations(db, this.leases, now);
    this.lineage = new WorkflowLineageRepository(
      db,
      (owner, id) => this.owned(owner, id),
      (owner, identity, input) => this.prepare(owner, identity, input),
      now,
    );
    this.recovery = new WorkflowRecovery(db, (owner, id) => this.owned(owner, id), now);
    this.cancellations = new WorkflowCancellations(db, kind, now);
    this.operations = new WorkflowOperations(
      "sync",
      {
        one: <T>(sql: string, ...values: (string | number | null)[]) =>
          db.query<T, (string | number | null)[]>(sql).get(...values),
        run: (sql, ...values) => db.query(sql).run(...values),
        get: (id) => this.get(id),
        owned: (owner, id) => this.owned(owner, id),
        guard: (lease, work) => this.leases.guard(lease, work),
        cancellation: (id) => this.cancellations.get(id),
        assertContinuing: (id) => this.cancellations.assertContinuing(id),
        allowRetry: (id) => this.steps.allowRetry(id),
        effectiveSteps: (id) => this.steps.effective(id),
      },
      {
        read: { transaction: (work) => work() },
        write: { transaction: (work) => db.transaction(work).immediate() },
      },
      kind,
      now,
    );
  }
  private row(id: string) {
    const value = this.db
      .query<WorkflowRecordRow, [string, string]>(
        "SELECT p.ownerId,p.record,p.request,p.sourceProjectId,j.phase,j.error,j.updatedAt,j.receipt,j.nextRunAt FROM publication_plans p JOIN publication_jobs j ON j.id=p.id WHERE p.kind=? AND p.id=?",
      )
      .get(this.kind, id);
    if (!value) throw new DeliveryError("notFound", 404);
    return value;
  }
  get(id: string): WorkflowRecord {
    const row = this.row(id);
    return completeWorkflowRecord({
      ...readWorkflowJob(row, id, this.kind),
      steps: this.steps.list(id),
      observations: this.observations.list(id),
      nextRunAt: row.phase === "waiting" ? row.nextRunAt : null,
      cancellation: this.cancellations.get(id),
      recoveryEvidence: this.recovery.list(id),
      resolutions: workflowResolutions(this.reads, id),
      lineage: readWorkflowLineage(this.reads, id),
      confirmations: this.db
        .query<WorkflowConfirmationRow, [string]>(
          "SELECT actor,fingerprint,createdAt,resume,details FROM publication_confirmations WHERE jobId=? ORDER BY id",
        )
        .all(id)
        .map(readWorkflowConfirmation),
    });
  }
  owned(owner: string, id: string) {
    if (this.row(id).ownerId !== owner) throw new DeliveryError("notFound", 404);
    return this.get(id);
  }
  owner(id: string) {
    return this.row(id).ownerId;
  }
  transaction<T>(work: () => T): T {
    return this.db.transaction(work).immediate();
  }
  list(owner: string, space: string, sourceProjectId?: string) {
    return this.db
      .query<{ id: string }, [string, string, string, string | null]>(
        "SELECT id FROM publication_plans WHERE kind=? AND ownerId=? AND spaceId=? AND sourceProjectId IS ? ORDER BY rowid DESC LIMIT 50",
      )
      .all(this.kind, owner, space, sourceProjectId ?? null)
      .map((row) => this.get(row.id));
  }
  prepare(owner: string, identity: string, input: WorkflowInput) {
    return this.operations.prepare(owner, identity, input);
  }
  queueState(owner: string, id: string, fingerprint: string, resume = false) {
    return this.operations.queueState(owner, id, fingerprint, resume);
  }
  queue(
    owner: string,
    id: string,
    fingerprint: string,
    authorize: (plan: WorkflowPlan) => void,
    resume = false,
    confirmation: JsonValue = null,
  ) {
    return this.operations.queue(owner, id, fingerprint, authorize, resume, confirmation);
  }
  finish(lease: PublicationLease, phase: WorkflowCompletion, receipt: JsonValue, error: string | null) {
    return this.operations.finish(lease, phase, receipt, error);
  }
  wait(lease: PublicationLease, until: number) {
    return this.operations.wait(lease, until);
  }
  cancel(owner: string, id: string) {
    this.cancellations.request(owner, id);
    return this.owned(owner, id);
  }
}
