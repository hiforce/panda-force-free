import type {
  JsonValue,
  WorkflowConfirmation,
  WorkflowPhase,
  WorkflowPlan,
  WorkflowRecord,
} from "../../../shared/delivery/workflow.js";
import { DeliveryError } from "../errors.js";
import { digest } from "../digest.js";
import { workflowJson } from "./json.js";

/** Missing source scope retains the exact legacy fingerprint. File scope is part of immutable identity. */
export function workflowPlanInput(
  plan: Pick<WorkflowPlan, "id" | "projectId" | "spaceId" | "connectionId" | "payload" | "sourceProjectId">,
) {
  return {
    id: plan.id,
    projectId: plan.projectId,
    spaceId: plan.spaceId,
    connectionId: plan.connectionId,
    payload: plan.payload,
    ...(plan.sourceProjectId === undefined ? {} : { sourceProjectId: plan.sourceProjectId }),
  };
}
export function readWorkflowPlan(record: string, request: string, id: string, kind: string): WorkflowPlan {
  const plan = JSON.parse(record) as WorkflowPlan;
  if (
    plan.id !== id ||
    plan.kind !== kind ||
    plan.fingerprint !== request ||
    (plan.sourceProjectId !== undefined &&
      (plan.sourceProjectId !== plan.projectId || !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/.test(plan.sourceProjectId))) ||
    digest(workflowJson(workflowPlanInput(plan), 1024 * 1024)) !== plan.fingerprint
  )
    throw new DeliveryError("invalidSnapshot", 409);
  return plan;
}

export interface WorkflowRecordRow {
  ownerId: string;
  record: string;
  request: string;
  phase: WorkflowPhase;
  error: string | null;
  updatedAt: number;
  receipt: string | null;
  nextRunAt: number;
  sourceProjectId: string | null;
}

export type WorkflowConfirmationRow = Omit<WorkflowConfirmation, "details" | "resume"> & {
  details: string;
  resume: number;
};

export function readWorkflowConfirmation(row: WorkflowConfirmationRow): WorkflowConfirmation {
  return { ...row, resume: Boolean(row.resume), details: JSON.parse(row.details) };
}

export function readWorkflowJob(row: WorkflowRecordRow, id: string, kind: string) {
  const plan = readWorkflowPlan(row.record, row.request, id, kind);
  if ((plan.sourceProjectId ?? null) !== row.sourceProjectId) throw new DeliveryError("invalidSnapshot", 409);
  return {
    plan,
    phase: row.phase,
    error: row.error,
    updatedAt: row.updatedAt,
    receipt: (row.receipt ? JSON.parse(row.receipt) : null) as WorkflowRecord["receipt"],
  };
}

/** The continuation token fences the exact durable snapshot a caller reviewed. */
export function completeWorkflowRecord(record: Omit<WorkflowRecord, "continuationToken">): WorkflowRecord {
  const { plan, phase, updatedAt, steps, resolutions, confirmations, cancellation, lineage } = record;
  const continuationToken = digest(
    workflowJson(
      {
        fingerprint: plan.fingerprint,
        phase,
        updatedAt,
        steps,
        resolutions,
        confirmationCount: confirmations.length,
        cancellation,
        lineage,
      } as unknown as JsonValue,
      2 * 1024 * 1024,
    ),
  );
  return { ...record, continuationToken };
}
