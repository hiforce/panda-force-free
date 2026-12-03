import type { MySQLMetadataContext } from "./mysql-context.js";
import type { AsyncMetadataStore } from "../metadata-ports.js";
import type { KnowledgeReceipt } from "../../../shared/knowledge/tasks.js";
import { KnowledgeTaskError, type KnowledgeTaskRow, type KnowledgeTaskReads } from "../tasks/contracts.js";
import { decodeMySQLTask, type MySQLStoredTask } from "./mysql-records.js";
import { MySQLKnowledgeCatalogStore } from "./mysql-catalog.js";
import type { KnowledgeCatalogProjection } from "../catalog/contracts.js";
import {
  assertDeliveryCompletion,
  deliveryCatalogAdmission,
  knowledgeDeliveryStatements,
} from "./delivery-persistence.js";

const statements = knowledgeDeliveryStatements("mysql");

/** Owns delivery metadata transitions on the application's one transactional connection. */
export class MySQLKnowledgeTaskDelivery {
  constructor(
    private readonly db: MySQLMetadataContext,
    private readonly reads: Pick<AsyncMetadataStore<KnowledgeTaskReads>, "get">,
  ) {}
  async denyDelivery(owner: string, id: string, digest: string, now: number) {
    return await this.db.atomic(async () => {
      await this.db.execute(statements.deny, [now, owner, id, digest]);
    });
  }
  async complete(
    owner: string,
    id: string,
    digest: string,
    receipt: KnowledgeReceipt,
    now: number,
    projection?: KnowledgeCatalogProjection,
  ) {
    const encodedReceipt = JSON.stringify(receipt);
    return await this.db.atomic(async () => {
      const { changes } = await this.db.execute(statements.complete, [encodedReceipt, now, owner, id, digest]);
      const task = await this.reads.get(owner, id);
      assertDeliveryCompletion(task, changes, digest, encodedReceipt);
      if (
        projection &&
        !(await new MySQLKnowledgeCatalogStore(this.db).save(
          deliveryCatalogAdmission(task, digest, receipt),
          projection,
        ))
      )
        throw new KnowledgeTaskError("conflict");
      return task;
    });
  }
  async outputFailed(owner: string, id: string, digest: string, now: number) {
    return await this.db.atomic(async () => {
      await this.db.execute(statements.fail, [now, now, owner, id, digest]);
    });
  }
  async rejectDelivery(
    owner: string,
    id: string,
    digest: string,
    reason: "sourceChanged" | "targetChanged",
    now: number,
  ) {
    return await this.db.atomic(async () => {
      await this.db.execute(statements.reject, [reason, now, owner, id, digest]);
    });
  }
  async retryOutput(owner: string, id: string, now: number) {
    return await this.db.atomic(async () => {
      const changed = await this.db.execute(statements.retry, [now, owner, id]);
      if (!changed.changes) throw new KnowledgeTaskError("conflict");
      return await this.reads.get(owner, id);
    });
  }
  async nextOutput(now = Date.now()): Promise<KnowledgeTaskRow | null> {
    return await this.db.atomic(async () => {
      const found = await this.db.one<MySQLStoredTask>(statements.next, [now]);
      return found ? decodeMySQLTask(found) : null;
    });
  }
}
