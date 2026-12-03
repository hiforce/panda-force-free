import { resolvedWorkflowSteps } from "../../../shared/delivery/recovery.js";
import type {
  JsonValue,
  WorkflowLineage,
  WorkflowResolution,
  WorkflowStep,
} from "../../../shared/delivery/workflow.js";
import {
  StorageSession,
  type StorageMode,
  type StorageResult,
  type StorageTransaction,
  type StorageValue,
} from "../../../shared/storage/session.js";
import { digest } from "../digest.js";
import { DeliveryError } from "../errors.js";
import { workflowJson } from "./json.js";
import type { PublicationLease } from "./lease-contract.js";
import { decodeWorkflowStep, type StepRow } from "./workflow-step-read.js";

type Binding = string | number | null;
type Changes = { changes: number; lastInsertRowid: number | bigint };
interface WorkflowStepQueries {
  one<T>(statement: string, values: Binding[]): StorageValue<T | null>;
  write(statement: string, values: Binding[]): StorageValue<Changes>;
}

/** Both dialects use the same commands and bind all data values. The prefix belongs to the storage adapter. */
export function workflowStepRows(db: WorkflowStepQueries, prefix: "" | "panda_force_") {
  const steps = prefix + "publication_steps";
  const confirmations = prefix + "publication_confirmations";
  return {
    previous: (job: string, key: string) =>
      db.one<StepRow>(`SELECT * FROM ${steps} WHERE jobId=? AND stepKey=? ORDER BY attempt DESC LIMIT 1`, [job, key]),
    count: () => db.one<{ n: number }>(`SELECT count(*) AS n FROM ${steps}`, []),
    insert: (job: string, key: string, operation: string, attempt: number, hash: string, now: number) =>
      db.write(
        `INSERT INTO ${steps}(jobId,stepKey,operation,attempt,outcome,requestHash,createdAt) VALUES(?,?,?,?,'pending',?,?)`,
        [job, key, operation, attempt, hash, now],
      ),
    freezeRetry: (id: number) => db.write(`UPDATE ${steps} SET retryAllowed=0 WHERE id=?`, [id]),
    find: (id: number) => db.one<StepRow>(`SELECT * FROM ${steps} WHERE id=?`, [id]),
    settle: (
      job: string,
      id: number,
      outcome: "succeeded" | "rejected",
      payload: string,
      error: string | null,
      now: number,
    ) =>
      db.write(
        `UPDATE ${steps} SET outcome=?,result=?,error=?,completedAt=? WHERE jobId=? AND id=? AND outcome='pending'`,
        [outcome, payload, error, now, job, id],
      ),
    allowRetry: (job: string) =>
      db.write(`UPDATE ${steps} SET retryAllowed=1 WHERE jobId=? AND outcome='rejected' AND replacedBy IS NULL`, [job]),
    latestConfirmation: (job: string) =>
      db.one<{ resume: number }>(`SELECT resume FROM ${confirmations} WHERE jobId=? ORDER BY id DESC LIMIT 1`, [job]),
    replaceRejected: (job: string, before: number, after: number) =>
      db.write(`UPDATE ${steps} SET replacedBy=?,retryAllowed=0 WHERE id=? AND jobId=?`, [after, before, job]),
  };
}

interface WorkflowStepPorts<M extends StorageMode> extends StorageTransaction<M> {
  read: StorageTransaction<M>;
  guard<T>(lease: PublicationLease, work: () => StorageResult<M, T>): StorageResult<M, T>;
  continuing(job: string): StorageValue<void>;
  unsealed(job: string): StorageValue<void>;
  list(job: string): StorageValue<WorkflowStep[]>;
  lineage(job: string): StorageValue<WorkflowLineage>;
  resolutions(job: string): StorageValue<WorkflowResolution[]>;
}

interface StepIntent {
  job: string;
  key: string;
  operation: string;
  requestHash: string;
}
interface StepDispatch {
  step: WorkflowStep;
  send: boolean;
}

function verifyReplay(intent: StepIntent, prior: { requestHash: string; operation: string }) {
  if (intent.requestHash !== prior.requestHash || intent.operation !== prior.operation)
    throw new DeliveryError("conflict", 409);
}

function replacementFor(steps: readonly WorkflowStep[], rejectedKey: string, replacementKey: string) {
  const latest = new Map(steps.map((step) => [step.key, step]));
  const before = latest.get(rejectedKey);
  const after = latest.get(replacementKey);
  if (
    !before ||
    !after ||
    before.outcome !== "rejected" ||
    after.outcome !== "succeeded" ||
    after.id <= before.id ||
    after.operation !== before.operation ||
    (before.replacedBy !== null && before.replacedBy !== after.id)
  )
    throw new DeliveryError("invalidReceipt", 409);
  return { before: before.id, after: after.id };
}

/** A restart only observes persisted intents. Lease owners must commit a new intent before dispatching remotely. */
export class WorkflowStepStore<M extends StorageMode> {
  private readonly scope: StorageSession<M>;
  private readonly reads: StorageSession<M>;

  constructor(
    mode: M,
    private readonly rows: ReturnType<typeof workflowStepRows>,
    private readonly ports: WorkflowStepPorts<M>,
    private readonly now = Date.now,
  ) {
    this.scope = new StorageSession(mode, ports, "publication workflow step");
    this.reads = new StorageSession(mode, ports.read, "publication workflow step read");
  }

  private guard<T>(lease: PublicationLease, write: () => StorageValue<T>): StorageResult<M, T> {
    return this.ports.guard(lease, () => this.scope.run(write));
  }

  list(job: string) {
    return this.reads.transaction(() => this.ports.list(job));
  }

  effective(job: string) {
    return this.reads.transaction(() =>
      this.reads.step(this.ports.lineage(job), (lineage) =>
        this.reads.step(this.ports.list(job), (steps) =>
          this.reads.step(this.ports.resolutions(job), (resolutions) => [
            ...lineage.steps,
            ...resolvedWorkflowSteps(steps, resolutions),
          ]),
        ),
      ),
    );
  }

  intent(lease: PublicationLease, key: string, operation: string, input: JsonValue): StorageResult<M, StepDispatch> {
    return this.scope.transaction(() => {
      if (!/^[a-z][a-z0-9.-]{0,99}$/.test(key) || !/^[a-z][a-z0-9.-]{0,63}$/.test(operation))
        throw new DeliveryError("invalidInput");
      const intent = { job: lease.id, key, operation, requestHash: digest(workflowJson(input, 1024 * 1024)) };
      return this.guard(lease, () =>
        this.scope.step(this.ports.continuing(lease.id), () =>
          this.scope.step(this.rows.previous(lease.id, key), (previous) => this.resolveIntent(intent, previous)),
        ),
      );
    });
  }

  private resolveIntent(intent: StepIntent, previous: StepRow | null): StorageValue<StepDispatch> {
    if (!previous)
      return this.scope.step(this.ports.lineage(intent.job), ({ steps }) => {
        const inherited = steps.filter((step) => step.key === intent.key).at(-1);
        if (!inherited) return this.insertIntent(intent);
        verifyReplay(intent, inherited);
        return { step: inherited, send: false };
      });
    verifyReplay(intent, previous);
    if (previous.outcome === "rejected" && previous.retryAllowed && previous.replacedBy === null)
      return this.insertIntent(intent, previous);
    const step = decodeWorkflowStep(previous);
    return this.scope.step(this.ports.resolutions(intent.job), (resolutions) => ({
      step: resolvedWorkflowSteps([step], resolutions)[0]!,
      send: false,
    }));
  }

  private insertIntent({ job, key, operation, requestHash }: StepIntent, previous?: StepRow) {
    return this.scope.step(this.rows.count(), (count) => {
      if (count!.n >= 100000) throw new DeliveryError("historyFull", 507);
      return this.scope.step(
        this.rows.insert(job, key, operation, (previous?.attempt || 0) + 1, requestHash, this.now()),
        ({ lastInsertRowid }) =>
          this.scope.step(previous ? this.rows.freezeRetry(previous.id) : undefined, () =>
            this.scope.step(this.rows.find(Number(lastInsertRowid)), (row) => ({
              step: decodeWorkflowStep(row!),
              send: true,
            })),
          ),
      );
    });
  }

  settle(
    lease: PublicationLease,
    id: number,
    outcome: "succeeded" | "rejected",
    result: JsonValue,
    error: string | null,
  ) {
    return this.scope.transaction(() => {
      const payload = workflowJson(result, 128 * 1024);
      if (error && !/^[a-z][a-zA-Z0-9]{0,80}$/.test(error)) throw new DeliveryError("invalidInput");
      return this.guard(lease, () =>
        this.scope.step(this.rows.settle(lease.id, id, outcome, payload, error, this.now()), ({ changes }) => {
          if (changes !== 1) throw new DeliveryError("conflict", 409);
        }),
      );
    });
  }

  /** Only an explicit resume may authorize another attempt after a definitive rejection. */
  allowRetry(job: string) {
    return this.scope.transaction(() =>
      this.scope.step(this.ports.unsealed(job), () =>
        this.scope.step(this.effective(job), (steps) => {
          if (steps.some((step) => step.outcome === "pending")) throw new DeliveryError("outcomeUnknown", 409);
          return this.scope.step(this.rows.allowRetry(job), () => undefined);
        }),
      ),
    );
  }

  /** Retain the original rejection and point to a confirmed replacement of the same operation. */
  replaceRejected(lease: PublicationLease, rejectedKey: string, replacementKey: string) {
    return this.scope.transaction(() =>
      this.guard(lease, () =>
        this.scope.step(this.rows.latestConfirmation(lease.id), (confirmation) => {
          if (!confirmation?.resume) throw new DeliveryError("publicationConfirmationRequired", 409);
          return this.scope.step(this.effective(lease.id), (steps) => {
            const { before, after } = replacementFor(steps, rejectedKey, replacementKey);
            return this.scope.step(this.rows.replaceRejected(lease.id, before, after), () => undefined);
          });
        }),
      ),
    );
  }
}
