import type { Database } from "bun:sqlite";
import type { KnowledgeReceipt } from "../../../shared/knowledge/tasks.js";
import {
  KnowledgeTaskError,
  type KnowledgeDeliveryTasks,
  type KnowledgeTaskRow,
  type KnowledgeTaskReads,
} from "../tasks/contracts.js";
import { decodeTask, type StoredTask } from "./task-records.js";
import { KnowledgeCatalogStore } from "./catalog.js";
import type { KnowledgeCatalogProjection } from "../catalog/contracts.js";

import {
  assertDeliveryCompletion,
  deliveryCatalogAdmission,
  knowledgeDeliveryStatements,
} from "./delivery-persistence.js";

const statements = knowledgeDeliveryStatements("sqlite");

/** Owns delivery metadata transitions on the application's one transactional connection. */
export class KnowledgeTaskDelivery implements KnowledgeDeliveryTasks {
  constructor(
    private readonly db: Database,
    private readonly reads: Pick<KnowledgeTaskReads, "get">,
  ) {}
  denyDelivery(owner: string, id: string, digest: string, now: number) {
    this.db.query(statements.deny).run(now, owner, id, digest);
  }
  complete(
    owner: string,
    id: string,
    digest: string,
    receipt: KnowledgeReceipt,
    now: number,
    projection?: KnowledgeCatalogProjection,
  ) {
    const encodedReceipt = JSON.stringify(receipt);
    return this.db
      .transaction(() => {
        const { changes } = this.db.query(statements.complete).run(encodedReceipt, now, owner, id, digest);
        const task = this.reads.get(owner, id);
        assertDeliveryCompletion(task, changes, digest, encodedReceipt);
        if (
          projection &&
          !new KnowledgeCatalogStore(this.db).save(deliveryCatalogAdmission(task, digest, receipt), projection)
        )
          throw new KnowledgeTaskError("conflict");
        return task;
      })
      .immediate();
  }

  outputFailed(owner: string, id: string, digest: string, now: number) {
    this.db.query(statements.fail).run(now, now, owner, id, digest);
  }
  rejectDelivery(owner: string, id: string, digest: string, reason: "sourceChanged" | "targetChanged", now: number) {
    this.db.query(statements.reject).run(reason, now, owner, id, digest);
  }

  retryOutput(owner: string, id: string, now: number) {
    const changed = this.db.query(statements.retry).run(now, owner, id);
    if (!changed.changes) throw new KnowledgeTaskError("conflict");
    return this.reads.get(owner, id);
  }

  nextOutput(now = Date.now()): KnowledgeTaskRow | null {
    const found = this.db.query<StoredTask, [number]>(statements.next).get(now);
    return found ? decodeTask(found) : null;
  }
}
