import { resolvedWorkflowSteps } from "../../../shared/delivery/recovery.js";
import type { WorkflowPlan, WorkflowRecord } from "../../../shared/delivery/workflow.js";
import {
  StorageSession,
  type StorageMode,
  type StorageTransaction,
  type StorageValue,
} from "../../../shared/storage/session.js";
import { digest } from "../digest.js";
import { DeliveryError } from "../errors.js";
import { workflowJson } from "./json.js";

export type WorkflowSuccessorInput = Omit<WorkflowPlan, "kind" | "fingerprint" | "createdAt" | "expiresAt">;
type Binding = string | number;

interface WorkflowLineagePorts<M extends StorageMode> extends StorageTransaction<M> {
  one<T>(sql: string, values: readonly Binding[]): StorageValue<T | null>;
  write(sql: string, values: readonly Binding[]): StorageValue<unknown>;
  owned(owner: string, id: string): StorageValue<WorkflowRecord>;
  successor(id: string): StorageValue<string | null>;
  prepare(owner: string, identity: string, input: WorkflowSuccessorInput): StorageValue<WorkflowRecord>;
}

interface SuccessorIntent {
  owner: string;
  parentId: string;
  stateToken: string;
  input: WorkflowSuccessorInput;
}

function assertCanSeal(parent: WorkflowRecord, leaseUntil: number, now: number, { parentId, input }: SuccessorIntent) {
  if (leaseUntil > now || !["prepared", "failed", "cancelled", "needsAttention"].includes(parent.phase))
    throw new DeliveryError("recoveryBusy", 409);
  if (resolvedWorkflowSteps(parent.steps, parent.resolutions).some((step) => step.outcome === "pending"))
    throw new DeliveryError("outcomeUnknown", 409);
  if (parent.lineage.depth >= 16) throw new DeliveryError("historyFull", 507);
  const { plan } = parent;
  if (
    input.id === parentId ||
    input.projectId !== plan.projectId ||
    input.sourceProjectId !== plan.sourceProjectId ||
    input.spaceId !== plan.spaceId ||
    input.connectionId !== plan.connectionId
  )
    throw new DeliveryError("invalidInput");
}

/** Execute one lineage decision within the caller's native transaction. */
export class WorkflowLineageWriter<M extends StorageMode> {
  private readonly scope: StorageSession<M>;

  constructor(
    mode: M,
    private readonly ports: WorkflowLineagePorts<M>,
    private readonly prefix: "" | "panda_force_",
    private readonly now: () => number,
  ) {
    this.scope = new StorageSession(mode, ports, "publication workflow lineage");
  }

  create(
    owner: string,
    parentId: string,
    stateToken: string,
    input: WorkflowSuccessorInput,
    authorize: (parent: WorkflowRecord) => StorageValue<void>,
  ) {
    const intent = { owner, parentId, stateToken, input };
    return this.scope.transaction(() =>
      this.scope.step(this.ports.owned(owner, parentId), (parent) =>
        this.scope.step(authorize(parent), () =>
          this.scope.step(this.ports.successor(parentId), (successor) =>
            successor ? this.replay(owner, successor, input) : this.prepareSuccessor(parent, intent),
          ),
        ),
      ),
    );
  }

  private replay(owner: string, successor: string, input: WorkflowSuccessorInput) {
    return this.scope.step(this.ports.owned(owner, successor), (child) => {
      if (digest(workflowJson({ ...input, id: child.plan.id }, 1024 * 1024)) !== child.plan.fingerprint)
        throw new DeliveryError("planSuperseded", 409);
      return child;
    });
  }

  private prepareSuccessor(parent: WorkflowRecord, intent: SuccessorIntent) {
    if (parent.continuationToken !== intent.stateToken) throw new DeliveryError("recoveryChanged", 409);
    const { parentId, input } = intent;
    const jobs = this.prefix + "publication_jobs";
    const plans = this.prefix + "publication_plans";
    return this.scope.step(
      this.ports.one<{ leaseUntil: number }>(`SELECT leaseUntil FROM ${jobs} WHERE id=?`, [parentId]),
      (lease) => {
        assertCanSeal(parent, lease!.leaseUntil, this.now(), intent);
        return this.scope.step(this.ports.one(`SELECT id FROM ${plans} WHERE id=?`, [input.id]), (existing) => {
          if (existing) throw new DeliveryError("conflict", 409);
          return this.scope.step(
            this.ports.one<{ identity: string | null }>(`SELECT identity FROM ${plans} WHERE id=?`, [parentId]),
            (row) => {
              if (!row?.identity) throw new DeliveryError("planSuperseded", 409);
              return this.seal(parent, intent, row.identity);
            },
          );
        });
      },
    );
  }

  private seal(parent: WorkflowRecord, { owner, parentId, stateToken, input }: SuccessorIntent, identity: string) {
    const plans = this.prefix + "publication_plans";
    const jobs = this.prefix + "publication_jobs";
    const successors = this.prefix + "publication_successors";
    return this.scope.step(this.ports.write(`UPDATE ${plans} SET identity=NULL WHERE id=?`, [parentId]), () =>
      this.scope.step(this.ports.prepare(owner, identity, input), (child) =>
        this.scope.step(
          this.ports.write(
            `INSERT INTO ${successors}(parentId,childId,actor,createdAt,fingerprint,stateToken) VALUES(?,?,?,?,?,?)`,
            [parentId, child.plan.id, owner, this.now(), parent.plan.fingerprint, stateToken],
          ),
          () =>
            this.scope.step(
              this.ports.write(`UPDATE ${jobs} SET leaseFence=leaseFence+1,leaseUntil=0 WHERE id=?`, [parentId]),
              () => this.ports.owned(owner, child.plan.id),
            ),
        ),
      ),
    );
  }
}
