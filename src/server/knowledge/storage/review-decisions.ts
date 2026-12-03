import type { Database } from "bun:sqlite";
import type { KnowledgeReviewDecisions, KnowledgeReviewLease } from "../review/contracts.js";
import { KnowledgeTaskError } from "../tasks/contracts.js";
import { currentAutomaticReview } from "./review-executions.js";
import {
  admitReviewValues,
  finishReviewValues,
  knowledgeReviewDecisionStatements,
  reviewDecisionIds,
} from "./review-decision-persistence.js";

const statements = knowledgeReviewDecisionStatements("sqlite");

/** Only a current independent review can admit the exact draft it examined. */
export class KnowledgeReviewDecisionsStore implements KnowledgeReviewDecisions {
  constructor(private readonly db: Database) {}
  latest(owner: string, taskId: string) {
    return this.latestFor(owner, [taskId])[0] ?? null;
  }
  latestFor(owner: string, taskIds: readonly string[]) {
    const ids = reviewDecisionIds(taskIds);
    if (!ids.length) return [];
    return this.db.query<KnowledgeReviewLease, string[]>(statements.latest(ids.length)).all(owner, ...ids);
  }
  finish(review: KnowledgeReviewLease, reportDigest: string, approved: boolean, now: number) {
    this.db
      .transaction(() => {
        if (!currentAutomaticReview(this.db, review)) throw new KnowledgeTaskError("leaseLost");
        const changed = this.db
          .query(statements.finish)
          .run(...finishReviewValues(review, reportDigest, approved, now));
        if (!changed.changes) throw new KnowledgeTaskError("leaseLost");
      })
      .immediate();
  }
  admit(review: KnowledgeReviewLease, reportDigest: string, outputDigest: string, now: number) {
    this.db
      .transaction(() => {
        if (
          !currentAutomaticReview(this.db, review) ||
          !this.db.query(statements.passed).get(review.id, review.token, reportDigest)
        )
          throw new KnowledgeTaskError("conflict");
        const changed = this.db.query(statements.admit).run(...admitReviewValues(review, outputDigest, now));
        if (!changed.changes) throw new KnowledgeTaskError("conflict");
      })
      .immediate();
  }
  pending() {
    return this.db.query<KnowledgeReviewLease, []>(statements.pending).get();
  }
}
