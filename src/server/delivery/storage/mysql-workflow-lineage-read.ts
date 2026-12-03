import type { WorkflowLineage } from "../../../shared/delivery/workflow.js";
import type { MySQLSession } from "../../database/mysql-session.js";
import {
  workflowLineagePath,
  type WorkflowAncestorLink,
  type WorkflowAncestorRow,
  type WorkflowObservationRow,
} from "./workflow-lineage-projection.js";
import { DeliveryError } from "../errors.js";
import { mysqlWorkflowResolutions } from "./mysql-workflow-resolutions.js";
import { mysqlReadWorkflowSteps } from "./mysql-workflow-step-read.js";
export async function mysqlWorkflowSuccessor(db: MySQLSession, job: string) {
  return (
    (
      await db.one<{
        childId: string;
      }>("SELECT childId FROM panda_force_publication_successors WHERE parentId=?", [job])
    )?.childId || null
  );
}
export async function mysqlAssertWorkflowUnsealed(db: MySQLSession, job: string) {
  if (await mysqlWorkflowSuccessor(db, job)) throw new DeliveryError("planSuperseded", 409);
}
/** Read provenance from the transaction already selected by the native repository. */
export async function mysqlReadWorkflowLineage(db: MySQLSession, job: string): Promise<WorkflowLineage> {
  const path = workflowLineagePath(job);
  let current = job;
  while (true) {
    const link = await db.one<WorkflowAncestorLink>(
      "SELECT parentId,fingerprint FROM panda_force_publication_successors WHERE childId=?",
      [current],
    );
    if (!link) break;
    path.assertParentAvailable(link.parentId);
    const row = await db.one<WorkflowAncestorRow>(
      "SELECT p.record,p.request,p.kind,p.ownerId,c.ownerId AS childOwner,c.kind AS childKind,c.record AS childRecord,c.request AS childRequest FROM panda_force_publication_plans p JOIN panda_force_publication_plans c ON c.id=? WHERE p.id=?",
      [current, link.parentId],
    );
    path.append(current, link, row);
    current = link.parentId;
  }
  const effects = path.effects(await mysqlWorkflowSuccessor(db, job));
  for (const parent of effects.ancestors) {
    const resolutions = await mysqlWorkflowResolutions(db, parent);
    effects.addSteps(parent, await mysqlReadWorkflowSteps(db, parent), resolutions);
    effects.addObservations(
      (await db.one<{ n: number }>("SELECT count(*) AS n FROM panda_force_publication_confirmations WHERE jobId=?", [
        parent,
      ]))!.n,
      await db.all<WorkflowObservationRow>(
        "SELECT observationKey AS `key`,requestHash,result,observedAt FROM panda_force_publication_observations WHERE jobId=?",
        [parent],
      ),
    );
  }
  return effects.result();
}
