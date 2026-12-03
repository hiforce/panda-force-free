import type { MySQLMetadataContext } from "./mysql-context.js";
import type { KnowledgeReviewLease } from "../review/contracts.js";
import { KnowledgeTaskError } from "../tasks/contracts.js";
import { mysqlCurrentAutomaticReview } from "./mysql-review-executions.js";
import {
  admitReviewValues,
  finishReviewValues,
  knowledgeReviewDecisionStatements,
  reviewDecisionIds,
} from "./review-decision-persistence.js";

const statements = knowledgeReviewDecisionStatements("mysql");

/** Only a current independent review can admit the exact draft it examined. */
export class MySQLKnowledgeReviewDecisionsStore {
  constructor(private readonly db: MySQLMetadataContext) {}
  async latest(owner: string, taskId: string) {
    return (await this.latestFor(owner, [taskId]))[0] ?? null;
  }
  async latestFor(owner: string, taskIds: readonly string[]) {
    const ids = reviewDecisionIds(taskIds);
    if (!ids.length) return [];
    return await this.db.all<KnowledgeReviewLease>(statements.latest(ids.length), [owner, ...ids]);
  }
  async finish(review: KnowledgeReviewLease, reportDigest: string, approved: boolean, now: number) {
    return await this.db.atomic(async () => {
      if (!(await mysqlCurrentAutomaticReview(this.db, review))) throw new KnowledgeTaskError("leaseLost");
      const changed = await this.db.execute(statements.finish, finishReviewValues(review, reportDigest, approved, now));
      if (!changed.changes) throw new KnowledgeTaskError("leaseLost");
    });
  }
  async admit(review: KnowledgeReviewLease, reportDigest: string, outputDigest: string, now: number) {
    return await this.db.atomic(async () => {
      if (
        !(await mysqlCurrentAutomaticReview(this.db, review)) ||
        !(await this.db.one(statements.passed, [review.id, review.token, reportDigest]))
      )
        throw new KnowledgeTaskError("conflict");
      const changed = await this.db.execute(statements.admit, admitReviewValues(review, outputDigest, now));
      if (!changed.changes) throw new KnowledgeTaskError("conflict");
    });
  }
  async pending() {
    return await this.db.one<KnowledgeReviewLease>(statements.pending);
  }
}
