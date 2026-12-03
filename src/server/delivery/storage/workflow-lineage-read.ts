import type { ReadQueries } from "../../database/read-queries.js";
import type { WorkflowLineage } from "../../../shared/delivery/workflow.js";
import { readWorkflowSteps } from "./workflow-step-read.js";
import { workflowResolutions } from "./workflow-resolutions.js";
import {
  workflowLineagePath,
  type WorkflowAncestorLink,
  type WorkflowAncestorRow,
  type WorkflowObservationRow,
} from "./workflow-lineage-projection.js";
import { DeliveryError } from "../errors.js";

export function workflowSuccessor(db: ReadQueries, job: string) {
  return (
    db.query<{ childId: string }, [string]>("SELECT childId FROM publication_successors WHERE parentId=?").get(job)
      ?.childId || null
  );
}
export function assertWorkflowUnsealed(db: ReadQueries, job: string) {
  if (workflowSuccessor(db, job)) throw new DeliveryError("planSuperseded", 409);
}

/** Ancestor effects remain in their original rows; this read model exposes their provenance. */
export function readWorkflowLineage(db: ReadQueries, job: string): WorkflowLineage {
  const path = workflowLineagePath(job);
  let current = job;
  while (true) {
    const link = db
      .query<WorkflowAncestorLink, [string]>("SELECT parentId,fingerprint FROM publication_successors WHERE childId=?")
      .get(current);
    if (!link) break;
    path.assertParentAvailable(link.parentId);
    const row = db
      .query<WorkflowAncestorRow, [string, string]>(
        "SELECT p.record,p.request,p.kind,p.ownerId,c.ownerId AS childOwner,c.kind AS childKind,c.record AS childRecord,c.request AS childRequest FROM publication_plans p JOIN publication_plans c ON c.id=? WHERE p.id=?",
      )
      .get(current, link.parentId);
    path.append(current, link, row);
    current = link.parentId;
  }
  const effects = path.effects(workflowSuccessor(db, job));
  for (const parent of effects.ancestors) {
    const resolutions = workflowResolutions(db, parent);
    effects.addSteps(parent, readWorkflowSteps(db, parent), resolutions);
    effects.addObservations(
      db
        .query<{ n: number }, [string]>("SELECT count(*) AS n FROM publication_confirmations WHERE jobId=?")
        .get(parent)!.n,
      db
        .query<WorkflowObservationRow, [string]>(
          "SELECT observationKey AS key,requestHash,result,observedAt FROM publication_observations WHERE jobId=?",
        )
        .all(parent),
    );
  }
  return effects.result();
}
