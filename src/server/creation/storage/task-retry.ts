import {
  StorageSession,
  type StorageMode,
  type StorageTransaction,
  type StorageValue,
} from "../../../shared/storage/session.js";
import { CreationError, type CreationTask } from "../contracts.js";
import { creationInteger, creationUuid } from "../validation.js";
import { matchesCreationAction, type CreationActions } from "./action-receipts.js";
import { creationSignature, creationTask, type CreationTaskRow } from "./records.js";

interface CreationRetryRecords extends CreationActions {
  row(owner: string, id: string): StorageValue<CreationTaskRow>;
  task(owner: string, id: string): StorageValue<CreationTask>;
  capacity(owner: string): StorageValue<void>;
  requeue(id: string, now: number): StorageValue<unknown>;
  resumeSave(id: string, now: number): StorageValue<unknown>;
}

/** Retry settles its task transition and receipt in the caller's native transaction. */
export class CreationTaskRetry<M extends StorageMode> {
  private readonly session: StorageSession<M>;

  constructor(
    mode: M,
    transaction: StorageTransaction<M>,
    private readonly records: CreationRetryRecords,
  ) {
    this.session = new StorageSession(mode, transaction, "creation retry");
  }

  retry(owner: string, id: string, operationId: string, now: number) {
    return this.session.run(() => {
      creationUuid(operationId);
      creationInteger(now);
      return this.session.transaction<CreationTask>(() =>
        this.session.step(this.records.row(owner, id), (row) => {
          const request = creationSignature({ action: "retry", taskId: id });
          return this.session.step(this.records.action(operationId), (receipt) => {
            if (matchesCreationAction(receipt, owner, () => request)) return creationTask(row);
            return this.session.step(this.transition(row, owner, id, now), () =>
              this.session.step(this.records.remember(owner, id, operationId, request, now), () =>
                this.records.task(owner, id),
              ),
            );
          });
        }),
      );
    });
  }

  private transition(row: CreationTaskRow, owner: string, id: string, now: number) {
    if (
      row.artifact !== null ||
      !(row.state === "failed" || row.state === "cancelled" || (row.state === "committing" && row.failure !== null))
    )
      throw new CreationError("conflict");
    if (row.outputDigest !== null) return this.records.resumeSave(id, now);
    return this.session.step(this.records.capacity(owner), () => this.records.requeue(id, now));
  }
}
