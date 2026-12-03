import { randomUUID } from "node:crypto";
import { KNOWLEDGE_LIMITS } from "../../../shared/knowledge/tasks.js";
import { KnowledgeTaskError, type KnowledgeSubmission } from "../tasks/contracts.js";

export function knowledgeSubmissionStatements(driver: "sqlite" | "mysql") {
  const prefix = driver === "mysql" ? "panda_force_" : "";
  const tasks = prefix + "knowledge_tasks";
  const active = "state IN ('queued','running','waiting','review','committing')";
  return {
    matching: `SELECT * FROM ${tasks} WHERE owner=? AND signature=? AND ${active}`,
    pending: `SELECT COUNT(*) AS count FROM ${tasks} WHERE owner=? AND ${active}`,
    insert: `INSERT INTO ${tasks}(id,owner,project,title,signature,inputDigest,dialogueDigest,state,createdAt,updatedAt,autoEligible) VALUES(?,?,?,?,?,?,?,'queued',?,?,?)`,
    receipt: `INSERT INTO ${prefix}knowledge_submissions(owner,operationId,requestHash,taskId) VALUES(?,?,?,?)`,
    adopt: `UPDATE ${prefix}knowledge_generation_origins SET \`manual\`=1 WHERE taskId=? AND owner=?`,
  };
}

export function prepareKnowledgeSubmission(input: KnowledgeSubmission, now: number, pending: number) {
  if (pending >= KNOWLEDGE_LIMITS.pendingPerOwner) throw new KnowledgeTaskError("budget");
  const id = randomUUID();
  return {
    id,
    values: [
      id,
      input.owner,
      input.project,
      input.title,
      input.signature,
      input.inputDigest,
      input.dialogueDigest,
      now,
      now,
      input.autoEligible === false ? 0 : 1,
    ] as const,
  };
}
