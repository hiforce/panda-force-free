import type { AsyncStore } from "../../shared/async-store.js";
import type {
  JsonValue,
  WorkflowPlan,
  WorkflowRecord,
  WorkflowRecoveryEvidence,
  WorkflowRecoveryReport,
  WorkflowResolution,
  WorkflowStep,
} from "../../shared/delivery/workflow.js";
import type { PublicationLease } from "./storage/lease-contract.js";

export type WorkflowInput = Omit<WorkflowPlan, "kind" | "fingerprint" | "createdAt" | "expiresAt">;
export type WorkflowCompletion = "completed" | "failed" | "needsAttention" | "cancelled";

export interface WorkflowPlanRecords {
  owned(owner: string, id: string): WorkflowRecord;
  list(owner: string, spaceId: string, sourceProjectId?: string): WorkflowRecord[];
  prepare(owner: string, identity: string, input: WorkflowInput): WorkflowRecord;
  queueState(
    owner: string,
    id: string,
    fingerprint: string,
    resume: boolean,
  ): {
    record: WorkflowRecord;
    ready: boolean;
  };
  queue(
    owner: string,
    id: string,
    fingerprint: string,
    authorize: (plan: WorkflowPlan) => void,
    resume: boolean,
    confirmation: JsonValue,
  ): WorkflowRecord;
  cancel(owner: string, id: string): WorkflowRecord;
  transaction<T>(work: () => T): T;
}
export interface NativeWorkflowPlanRecords extends Omit<AsyncStore<WorkflowPlanRecords>, "transaction"> {
  transaction<T>(work: () => T | Promise<T>): Promise<T>;
}

interface WorkflowLeases {
  acquire(): PublicationLease | null;
  guard<T>(lease: PublicationLease, operation: () => T): T;
}
interface NativeWorkflowLeases extends Pick<AsyncStore<WorkflowLeases>, "acquire"> {
  guard<T>(lease: PublicationLease, operation: () => T | Promise<T>): Promise<T>;
  release(lease: PublicationLease): Promise<void>;
}
interface WorkflowSteps {
  effective(id: string): WorkflowStep[];
  intent(
    lease: PublicationLease,
    key: string,
    operation: string,
    input: JsonValue,
  ): {
    step: WorkflowStep;
    send: boolean;
  };
  settle(
    lease: PublicationLease,
    id: number,
    outcome: "succeeded" | "rejected",
    result: JsonValue,
    error: string | null,
  ): void;
  replaceRejected(lease: PublicationLease, rejectedKey: string, replacementKey: string): void;
}
interface WorkflowObservations {
  record(lease: PublicationLease, key: string, request: JsonValue, result: JsonValue): void;
}
interface WorkflowCancellationCheck {
  assertContinuing(id: string): void;
}
interface WorkflowJobRecords {
  get(id: string): WorkflowRecord;
  owner(id: string): string;
  wait(lease: PublicationLease, until: number): WorkflowRecord;
  finish(lease: PublicationLease, phase: WorkflowCompletion, receipt: JsonValue, error: string | null): WorkflowRecord;
}

export interface WorkflowJobs extends WorkflowJobRecords {
  readonly leases: WorkflowLeases;
  readonly steps: WorkflowSteps;
  readonly observations: WorkflowObservations;
  readonly cancellations: WorkflowCancellationCheck;
}
export interface NativeWorkflowJobs extends AsyncStore<WorkflowJobRecords> {
  readonly leases: NativeWorkflowLeases;
  readonly steps: AsyncStore<WorkflowSteps>;
  readonly observations: AsyncStore<WorkflowObservations>;
  readonly cancellations: AsyncStore<WorkflowCancellationCheck>;
}

export interface WorkflowRecoveryRecords<Guard = () => void> {
  capture(
    owner: string,
    id: string,
    stepId: number,
  ): {
    record: WorkflowRecord;
    step: WorkflowStep;
    stateToken: string;
  };
  record(
    owner: string,
    id: string,
    stepId: number,
    stateToken: string,
    report: WorkflowRecoveryReport,
    authorize: Guard,
  ): WorkflowRecoveryEvidence;
  adopt(owner: string, id: string, evidenceId: string, authorize: Guard): WorkflowResolution;
}
export interface WorkflowLineageRecords<Guard = () => void> {
  create(owner: string, parentId: string, stateToken: string, input: WorkflowInput, authorize: Guard): WorkflowRecord;
}
export interface WorkflowPersistence extends WorkflowPlanRecords, WorkflowJobs {
  readonly recovery: WorkflowRecoveryRecords;
  readonly lineage: WorkflowLineageRecords;
}
export interface NativeWorkflowPersistence extends NativeWorkflowPlanRecords, NativeWorkflowJobs {
  readonly recovery: AsyncStore<WorkflowRecoveryRecords>;
  readonly lineage: AsyncStore<WorkflowLineageRecords>;
}
