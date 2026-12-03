import type { KnowledgeReceipt } from "../../../shared/knowledge/tasks.js";
import type { KnowledgeAdmission } from "../catalog/contracts.js";
import { KnowledgeTaskError, type KnowledgeTaskRow } from "../tasks/contracts.js";

export function knowledgeDeliveryStatements(driver: "sqlite" | "mysql") {
  const table = driver === "mysql" ? "panda_force_knowledge_tasks" : "knowledge_tasks";
  const update = `UPDATE ${table} SET `;
  const committing = " WHERE owner=? AND id=? AND state='committing'";
  const matchingOutput = committing + " AND outputDigest=?";
  const minimum = driver === "mysql" ? "LEAST" : "MIN";
  // Calculate the delay from the current attempt count before MySQL increments it.
  const backoff = `nextOutputAt=?+${minimum}(60000,1000*(1 << ${minimum}(outputAttempts,6)))`;
  return {
    deny: update + "state='cancelled',generation=generation+1,failure=NULL,updatedAt=?" + matchingOutput,
    complete: update + "state='completed',result=?,failure=NULL,updatedAt=?" + matchingOutput,
    fail: update + `failure='unavailable',${backoff},outputAttempts=outputAttempts+1,updatedAt=?` + matchingOutput,
    reject: update + "state='stale',failure=?,updatedAt=?" + matchingOutput,
    retry:
      update + "outputAttempts=0,nextOutputAt=0,failure=NULL,updatedAt=?" + committing + " AND failure='unavailable'",
    next: `SELECT * FROM ${table} WHERE state='committing' AND outputAttempts<6 AND nextOutputAt<=? ORDER BY updatedAt LIMIT 1`,
  };
}

export function assertDeliveryCompletion(
  task: KnowledgeTaskRow,
  changed: number,
  digest: string,
  encodedReceipt: string,
): void {
  if (
    !changed &&
    (task.state !== "completed" || task.outputDigest !== digest || JSON.stringify(task.result) !== encodedReceipt)
  )
    throw new KnowledgeTaskError("conflict");
}

export function deliveryCatalogAdmission(
  task: KnowledgeTaskRow,
  outputDigest: string,
  receipt: KnowledgeReceipt,
): KnowledgeAdmission {
  const { owner, id: taskId, project, inputDigest } = task;
  return { owner, taskId, project, outputDigest, inputDigest, receipt };
}
