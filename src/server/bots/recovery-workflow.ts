import { botCanRetryExecution } from "../../shared/bots/recovery.js";
import type { BotTask, BotBulkRetryResult } from "../../shared/bots/contracts.js";
import type { StorageMode, StorageSession, StorageValue } from "../../shared/storage/session.js";
import { botRecoveryReplay, type botRecoveryInput } from "./recovery-input.js";
import { transitionBotTask } from "./task-lifecycle.js";

type BatchRequest = ReturnType<typeof botRecoveryInput>;
type Receipt = { signature: string; result: string };
export const botExecutionRetryDetail = "Execution retry requested by its owner";

export interface BotRecoveryRecords {
  receipt(id: string): StorageValue<Receipt | undefined>;
  pending(): StorageValue<number>;
  task(id: string): StorageValue<BotTask | undefined>;
  requeue(id: string, task: BotTask): StorageValue<void>;
  remember(id: string, receipt: Receipt): StorageValue<void>;
}

/** Runs entirely inside the caller's transaction, including receipt replay and the queue writes. */
export function recoverBotTasks(
  session: Pick<StorageSession<StorageMode>, "step" | "sequence">,
  records: BotRecoveryRecords,
  request: BatchRequest,
  limit: number,
): StorageValue<BotBulkRetryResult> {
  const { id, signature, taskIds } = request;
  return session.step(records.receipt(id), (previous) => {
    if (previous) return botRecoveryReplay(previous, signature);
    return session.step(records.pending(), (pending) => {
      let queued = 0;
      const apply = session.sequence(taskIds, (taskId) =>
        session.step(records.task(taskId), (task) => {
          if (!task || !botCanRetryExecution(task) || pending + queued >= limit) return;
          return session.step(records.requeue(taskId, transitionBotTask(task, "resume")), () => {
            queued++;
          });
        }),
      );
      return session.step(apply, () => {
        const requested = taskIds.length;
        const result = { id, requested, queued, skipped: requested - queued };
        return session.step(records.remember(id, { signature, result: JSON.stringify(result) }), () => result);
      });
    });
  });
}
