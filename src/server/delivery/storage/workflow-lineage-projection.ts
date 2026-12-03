import { resolvedWorkflowSteps } from "../../../shared/delivery/recovery.js";
import type {
  WorkflowLineage,
  WorkflowObservation,
  WorkflowResolution,
  WorkflowStep,
} from "../../../shared/delivery/workflow.js";
import { DeliveryError } from "../errors.js";
import { readWorkflowPlan } from "./workflow-plan-read.js";

export interface WorkflowAncestorLink {
  parentId: string;
  fingerprint: string;
}

export interface WorkflowAncestorRow {
  record: string;
  request: string;
  kind: string;
  ownerId: string;
  childOwner: string;
  childKind: string;
  childRecord: string;
  childRequest: string;
}

export type WorkflowObservationRow = Omit<WorkflowObservation, "result"> & { result: string };

/** Read inherited effects only after validating every ancestor and scope. */
export function workflowLineagePath(job: string) {
  const ancestors: string[] = [];
  const seen = new Set([job]);
  return {
    assertParentAvailable(parent: string) {
      if (seen.has(parent) || ancestors.length >= 16) throw new DeliveryError("invalidSnapshot", 409);
    },
    append(current: string, link: WorkflowAncestorLink, row: WorkflowAncestorRow | null | undefined) {
      if (!row || row.ownerId !== row.childOwner || row.kind !== row.childKind || row.request !== link.fingerprint)
        throw new DeliveryError("invalidSnapshot", 409);
      const parent = readWorkflowPlan(row.record, row.request, link.parentId, row.kind);
      const child = readWorkflowPlan(row.childRecord, row.childRequest, current, row.childKind);
      if (
        parent.projectId !== child.projectId ||
        parent.spaceId !== child.spaceId ||
        parent.connectionId !== child.connectionId
      )
        throw new DeliveryError("invalidSnapshot", 409);
      ancestors.push(link.parentId);
      seen.add(link.parentId);
    },
    effects(successorId: string | null) {
      return workflowLineageEffects(
        {
          predecessorId: ancestors[0] || null,
          successorId,
          rootId: ancestors.at(-1) || job,
          depth: ancestors.length,
          confirmations: 0,
          steps: [],
          observations: [],
        },
        [...ancestors].reverse(),
      );
    },
  };
}

function workflowLineageEffects(lineage: WorkflowLineage, ancestors: readonly string[]) {
  const observations = new Map<string, WorkflowObservation>();
  return {
    ancestors,
    addSteps(parent: string, rawSteps: WorkflowStep[], resolutions: WorkflowResolution[]) {
      const steps = resolvedWorkflowSteps(rawSteps, resolutions);
      if (steps.some((step) => step.outcome === "pending")) throw new DeliveryError("outcomeUnknown", 409);
      for (const step of steps) {
        if (step.outcome !== "succeeded") continue;
        lineage.steps.push({
          ...step,
          sourceJobId: parent,
          resolution: resolutions.find((item) => item.stepId === step.id) || null,
        });
      }
    },
    addObservations(confirmations: number, rows: WorkflowObservationRow[]) {
      lineage.confirmations += confirmations;
      for (const row of rows) observations.set(row.key, { ...row, result: JSON.parse(row.result) });
      if (lineage.steps.length > 2048 || observations.size > 1024) throw new DeliveryError("historyFull", 507);
    },
    result() {
      lineage.steps.sort((a, b) => a.id - b.id);
      lineage.observations = [...observations.values()];
      return lineage;
    },
  };
}
