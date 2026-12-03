import { KNOWLEDGE_LIMITS } from "../../../shared/knowledge/tasks.js";
import type { KnowledgeReviewLease } from "../review/contracts.js";
import { KnowledgeTaskError } from "../tasks/contracts.js";

export function knowledgeReviewDecisionStatements(driver: "sqlite" | "mysql") {
  const prefix = driver === "mysql" ? "panda_force_" : "";
  const reviews = prefix + "knowledge_reviews";
  const tasks = prefix + "knowledge_tasks";
  const policies = prefix + "knowledge_review_policies";
  return {
    latest(count: number) {
      return `SELECT r.* FROM ${reviews} r JOIN (
          SELECT id,ROW_NUMBER() OVER (PARTITION BY taskId ORDER BY taskRevision DESC,policyRevision DESC,createdAt DESC,id DESC) AS position
          FROM ${reviews} WHERE owner=? AND taskId IN (${Array<string>(count).fill("?").join(",")})
        ) ranked ON ranked.id=r.id WHERE ranked.position=1`;
    },
    current: `SELECT 1 FROM ${tasks} t JOIN ${policies} p
    ON p.owner=t.owner AND p.project=t.project WHERE t.id=? AND t.owner=? AND t.state='review'
    AND t.autoEligible=1 AND t.reviewRevision=? AND t.inputDigest=? AND t.dialogueDigest=? AND t.draftDigest=?
    AND p.automatic=1 AND p.revision=?`,
    finish: `UPDATE ${reviews} SET state=?,reportDigest=?,finishedAt=?
        WHERE id=? AND token=? AND state='running' AND leaseUntil>? AND sessionId=? AND runId=?`,
    passed: `SELECT 1 FROM ${reviews} WHERE id=? AND token=? AND state='passed' AND reportDigest=?`,
    admit: `UPDATE ${tasks} SET state='committing',outputDigest=?,updatedAt=?
        WHERE id=? AND owner=? AND state='review' AND reviewRevision=? AND draftDigest=? AND autoEligible=1`,
    pending: `SELECT r.* FROM ${reviews} r
      JOIN ${tasks} t ON t.id=r.taskId JOIN ${policies} p ON p.owner=r.owner AND p.project=r.project
      WHERE r.state='passed' AND t.state='review' AND t.autoEligible=1 AND t.reviewRevision=r.taskRevision
      AND t.draftDigest=r.draftDigest AND p.automatic=1 AND p.revision=r.policyRevision ORDER BY r.createdAt LIMIT 1`,
  };
}

export function reviewDecisionIds(taskIds: readonly string[]): string[] {
  const ids = [...new Set(taskIds)];
  if (ids.length > KNOWLEDGE_LIMITS.pageSize) throw new KnowledgeTaskError("invalidInput");
  return ids;
}

export function currentReviewValues(review: KnowledgeReviewLease) {
  return [
    review.taskId,
    review.owner,
    review.taskRevision,
    review.inputDigest,
    review.dialogueDigest,
    review.draftDigest,
    review.policyRevision,
  ] as const;
}

export function finishReviewValues(review: KnowledgeReviewLease, reportDigest: string, approved: boolean, now: number) {
  return [
    approved ? "passed" : "needsReview",
    reportDigest,
    now,
    review.id,
    review.token,
    now,
    review.sessionId,
    review.runId,
  ] as const;
}

export function admitReviewValues(review: KnowledgeReviewLease, outputDigest: string, now: number) {
  return [outputDigest, now, review.taskId, review.owner, review.taskRevision, review.draftDigest] as const;
}
