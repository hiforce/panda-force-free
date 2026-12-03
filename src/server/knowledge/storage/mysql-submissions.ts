import type { MySQLMetadataContext } from "./mysql-context.js";
import type { AsyncMetadataStore } from "../metadata-ports.js";
import type {
  KnowledgeTaskRow,
  KnowledgeTaskReads,
  KnowledgeSubmission,
  KnowledgeSubmissionGuard,
} from "../tasks/contracts.js";
import { knowledgeSubmissionStatements, prepareKnowledgeSubmission } from "./submission-persistence.js";

const statements = knowledgeSubmissionStatements("mysql");

/** Owns submissions metadata transitions on the application's one transactional connection. */
export class MySQLKnowledgeTaskSubmissionsStore {
  constructor(
    private readonly db: MySQLMetadataContext,
    private readonly reads: AsyncMetadataStore<KnowledgeTaskReads>,
  ) {}
  async create(input: KnowledgeSubmission, now: number, guard?: KnowledgeSubmissionGuard): Promise<KnowledgeTaskRow> {
    return await this.db.atomic(async () => {
      const { owner, operationId, requestHash, signature } = input;
      const replay = await this.reads.submission(owner, operationId, requestHash);
      if (replay) return await this.finish(owner, replay.id, false, now, guard);
      const same = await this.db.one<{ id: string }>(statements.matching, [owner, signature]);
      const id = same?.id ?? (await this.insert(input, now));
      await this.db.execute(statements.receipt, [owner, operationId, requestHash, id]);
      return await this.finish(owner, id, !same, now, guard);
    });
  }

  private async insert(input: KnowledgeSubmission, now: number): Promise<string> {
    const { count } = (await this.db.one<{ count: number }>(statements.pending, [input.owner]))!;
    const task = prepareKnowledgeSubmission(input, now, count);
    await this.db.execute(statements.insert, task.values);
    return task.id;
  }

  private async finish(owner: string, id: string, created: boolean, now: number, guard?: KnowledgeSubmissionGuard) {
    if (guard) await guard(id, created, now);
    else await this.db.execute(statements.adopt, [id, owner]);
    return await this.reads.get(owner, id);
  }
}
