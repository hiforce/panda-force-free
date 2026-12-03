import type { Database } from "bun:sqlite";
import {
  KnowledgeTaskError,
  type KnowledgeTaskSubmissions,
  type KnowledgeTaskRow,
  type KnowledgeTaskReads,
  type KnowledgeSubmission,
  type KnowledgeSubmissionGuard,
} from "../tasks/contracts.js";
import { knowledgeSubmissionStatements, prepareKnowledgeSubmission } from "./submission-persistence.js";

const statements = knowledgeSubmissionStatements("sqlite");

/** Owns submissions metadata transitions on the application's one transactional connection. */
export class KnowledgeTaskSubmissionsStore implements KnowledgeTaskSubmissions {
  constructor(
    private readonly db: Database,
    private readonly reads: KnowledgeTaskReads,
  ) {}
  create(input: KnowledgeSubmission, now: number, guard?: KnowledgeSubmissionGuard): KnowledgeTaskRow {
    return this.db
      .transaction(() => {
        const { owner, operationId, requestHash, signature } = input;
        const replay = this.reads.submission(owner, operationId, requestHash);
        if (replay) return this.finish(owner, replay.id, false, now, guard);
        const same = this.db.query<{ id: string }, [string, string]>(statements.matching).get(owner, signature);
        const id = same?.id ?? this.insert(input, now);
        this.db.query(statements.receipt).run(owner, operationId, requestHash, id);
        return this.finish(owner, id, !same, now, guard);
      })
      .immediate();
  }

  private insert(input: KnowledgeSubmission, now: number): string {
    const { count } = this.db.query<{ count: number }, [string]>(statements.pending).get(input.owner)!;
    const task = prepareKnowledgeSubmission(input, now, count);
    this.db.query(statements.insert).run(...task.values);
    return task.id;
  }

  private finish(owner: string, id: string, created: boolean, now: number, guard?: KnowledgeSubmissionGuard) {
    if (guard) {
      const outcome = guard(id, created, now);
      if (outcome instanceof Promise) {
        void outcome.catch(() => {});
        throw new KnowledgeTaskError("unavailable");
      }
    } else {
      this.db.query(statements.adopt).run(id, owner);
    }
    return this.reads.get(owner, id);
  }
}
