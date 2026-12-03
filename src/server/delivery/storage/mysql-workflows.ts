import type { NativeWorkflowPersistence, WorkflowCompletion, WorkflowInput } from "../workflow-storage-port.js";
import type { JsonValue, WorkflowPlan, WorkflowRecord } from "../../../shared/delivery/workflow.js";
import type { MySQLSession } from "../../database/mysql-session.js";
import { DeliveryError } from "../errors.js";
import { MySQLPublicationLeases, type PublicationLease } from "./mysql-leases.js";
import { MySQLWorkflowCancellations } from "./mysql-workflow-cancellations.js";
import { mysqlReadWorkflowLineage } from "./mysql-workflow-lineage-read.js";
import { MySQLWorkflowLineageRepository } from "./mysql-workflow-lineage.js";
import { MySQLWorkflowObservations } from "./mysql-workflow-observations.js";
import { MySQLWorkflowRecovery } from "./mysql-workflow-recovery.js";
import { mysqlWorkflowResolutions } from "./mysql-workflow-resolutions.js";
import { MySQLWorkflowSteps } from "./mysql-workflow-steps.js";
import {
  completeWorkflowRecord,
  readWorkflowConfirmation,
  readWorkflowJob,
  type WorkflowConfirmationRow,
  type WorkflowRecordRow,
} from "./workflow-plan-read.js";
import { assertWorkflowKind, WorkflowOperations } from "./workflow-operations.js";

/** Typed workflow facades own payload validation. This store owns durable state, identity and execution leases. */
export class MySQLWorkflowRepository implements NativeWorkflowPersistence {
  readonly leases: MySQLPublicationLeases;
  readonly steps: MySQLWorkflowSteps;
  readonly observations: MySQLWorkflowObservations;
  readonly lineage: MySQLWorkflowLineageRepository;
  readonly recovery: MySQLWorkflowRecovery;
  readonly cancellations: MySQLWorkflowCancellations;
  private readonly operations: WorkflowOperations<"async">;
  constructor(
    private db: MySQLSession,
    readonly kind: string,
    now = Date.now,
  ) {
    assertWorkflowKind(kind);
    this.leases = new MySQLPublicationLeases(db, now, kind);
    this.steps = new MySQLWorkflowSteps(db, this.leases, now);
    this.observations = new MySQLWorkflowObservations(db, this.leases, now);
    this.lineage = new MySQLWorkflowLineageRepository(
      db,
      async (owner, id) => await this.owned(owner, id),
      async (owner, identity, input) => await this.prepare(owner, identity, input),
      now,
    );
    this.recovery = new MySQLWorkflowRecovery(db, async (owner, id) => await this.owned(owner, id), now);
    this.cancellations = new MySQLWorkflowCancellations(db, kind, now);
    this.operations = new WorkflowOperations(
      "async",
      {
        one: <T>(sql: string, ...values: (string | number | null)[]) => db.one<T>(sql, values),
        run: (sql, ...values) => db.execute(sql, values),
        get: (id) => this.get(id),
        owned: (owner, id) => this.owned(owner, id),
        guard: (lease, work) => this.leases.guard(lease, work),
        cancellation: (id) => this.cancellations.get(id),
        assertContinuing: (id) => this.cancellations.assertContinuing(id),
        allowRetry: (id) => this.steps.allowRetry(id),
        effectiveSteps: (id) => this.steps.effective(id),
      },
      {
        read: { transaction: (work) => db.read(work) },
        write: { transaction: (work) => db.write(work) },
      },
      kind,
      now,
    );
  }
  private async row(id: string) {
    const value = await this.db.one<WorkflowRecordRow>(
      "SELECT p.ownerId,p.record,p.request,p.sourceProjectId,j.phase,j.error,j.updatedAt,j.receipt,j.nextRunAt FROM panda_force_publication_plans p JOIN panda_force_publication_jobs j ON j.id=p.id WHERE p.kind=? AND p.id=?",
      [this.kind, id],
    );
    if (!value) throw new DeliveryError("notFound", 404);
    return value;
  }
  async get(id: string): Promise<WorkflowRecord> {
    return await this.db.read(async () => {
      const row = await this.row(id);
      return completeWorkflowRecord({
        ...readWorkflowJob(row, id, this.kind),
        steps: await this.steps.list(id),
        observations: await this.observations.list(id),
        nextRunAt: row.phase === "waiting" ? row.nextRunAt : null,
        cancellation: await this.cancellations.get(id),
        recoveryEvidence: await this.recovery.list(id),
        resolutions: await mysqlWorkflowResolutions(this.db, id),
        lineage: await mysqlReadWorkflowLineage(this.db, id),
        confirmations: (
          await this.db.all<WorkflowConfirmationRow>(
            "SELECT actor,fingerprint,createdAt,resume,details FROM panda_force_publication_confirmations WHERE jobId=? ORDER BY id",
            [id],
          )
        ).map(readWorkflowConfirmation),
      });
    });
  }
  async owned(owner: string, id: string) {
    return await this.db.read(async () => {
      if ((await this.row(id)).ownerId !== owner) throw new DeliveryError("notFound", 404);
      return await this.get(id);
    });
  }
  async owner(id: string) {
    return (await this.row(id)).ownerId;
  }
  async transaction<T>(work: () => T | Promise<T>): Promise<T> {
    return this.db.write(work);
  }
  async list(owner: string, space: string, sourceProjectId?: string) {
    return this.db.read(async () => {
      const rows = await this.db.all<{ id: string }>(
        "SELECT id FROM panda_force_publication_plans WHERE kind=? AND ownerId=? AND spaceId=? AND sourceProjectId <=> ? ORDER BY rowSequence DESC LIMIT 50",
        [this.kind, owner, space, sourceProjectId ?? null],
      );
      const records: WorkflowRecord[] = [];
      for (const { id } of rows) records.push(await this.get(id));
      return records;
    });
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
    authorize: (plan: WorkflowPlan) => void | Promise<void>,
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
  async cancel(owner: string, id: string) {
    return await this.db.write(async () => {
      await this.cancellations.request(owner, id);
      return await this.owned(owner, id);
    });
  }
}
