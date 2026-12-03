import {
  StorageSession,
  type StorageMode,
  type StorageTransaction,
  type StorageValue,
} from "../../../shared/storage/session.js";
import { CreationError, type CreationExecution, type CreationTask } from "../contracts.js";
import { creationInteger } from "../validation.js";
import {
  creationGoalCommand,
  creationGoalEvent,
  creationGoalResumeId,
  goalActionSignature,
  type CreationGoalCommand,
  type CreationGoalEvent,
  type CreationGoalStore,
} from "../goals/contracts.js";
import { matchesCreationAction, type CreationActions } from "./action-receipts.js";

interface CreationGoalRecords extends CreationActions {
  task(owner: string, taskId: string): StorageValue<CreationTask>;
  assertTask(owner: string, taskId: string): StorageValue<unknown>;
  assertExecution(execution: CreationExecution, now: number): StorageValue<unknown>;
  cancel(owner: string, taskId: string, now: number): StorageValue<CreationTask>;
  retry(owner: string, taskId: string, operationId: string, now: number): StorageValue<CreationTask>;
  event(owner: string, taskId: string): StorageValue<string | null>;
  save(owner: string, taskId: string, event: string): StorageValue<unknown>;
}

function definesGoal(action: CreationGoalCommand["action"]) {
  return action === "set" || action === "create";
}

function goalEvent(
  command: CreationGoalCommand,
  prior: CreationGoalEvent | null,
  task: CreationTask,
  now: number,
): CreationGoalEvent {
  const at = Math.max(now, (prior?.at ?? 0) + 1);
  if (command.action === "clear") return { at, goal: null };
  const defines = definesGoal(command.action);
  const paused =
    command.action === "pause" || (defines && (prior?.goal?.status === "paused" || task.state === "cancelled"));
  return {
    at,
    goal: {
      id: prior?.goal?.id ?? command.id,
      objective: defines ? command.objective! : prior!.goal!.objective,
      status: paused ? "paused" : "active",
      updatedAt: at,
    },
  };
}

/** Goal changes, execution fencing and receipts settle in the ledger's native transaction. */
export class CreationGoalWorkflow<M extends StorageMode> implements CreationGoalStore {
  private readonly session: StorageSession<M>;

  constructor(
    mode: M,
    transaction: StorageTransaction<M>,
    private readonly records: CreationGoalRecords,
  ) {
    this.session = new StorageSession(mode, transaction, "creation goal");
  }

  read(owner: string, taskId: string) {
    return this.session.run(() =>
      this.session.step(this.records.assertTask(owner, taskId), () => this.readEvent(owner, taskId)),
    );
  }

  check(owner: string, taskId: string, input: CreationGoalCommand) {
    return this.session.run(() => {
      const command = creationGoalCommand(input);
      return this.session.step(this.records.action(command.id), (receipt) =>
        matchesCreationAction(receipt, owner, () => goalActionSignature(taskId, command)),
      );
    });
  }

  command(owner: string, taskId: string, input: CreationGoalCommand, now: number, execution?: CreationExecution) {
    return this.session.run(() => {
      const command = creationGoalCommand(input);
      const request = goalActionSignature(taskId, command);
      creationInteger(now);
      return this.session.transaction<CreationGoalEvent>(() =>
        this.session.step(this.assertExecution(owner, taskId, now, execution), () =>
          this.session.step(this.records.task(owner, taskId), (task) =>
            this.apply(owner, taskId, task, command, request, now),
          ),
        ),
      );
    });
  }

  private assertExecution(owner: string, taskId: string, now: number, execution?: CreationExecution) {
    if (!execution) return;
    if (execution.owner !== owner || execution.taskId !== taskId) throw new CreationError("leaseLost");
    return this.records.assertExecution(execution, now);
  }

  private readEvent(owner: string, taskId: string) {
    return this.session.step(this.records.event(owner, taskId), (event) =>
      event === null ? null : creationGoalEvent(JSON.parse(event)),
    );
  }

  private apply(
    owner: string,
    taskId: string,
    task: CreationTask,
    command: CreationGoalCommand,
    request: string,
    now: number,
  ) {
    return this.session.step(this.records.action(command.id), (receipt) =>
      this.session.step(this.readEvent(owner, taskId), (prior) => {
        if (matchesCreationAction(receipt, owner, () => request)) {
          if (!prior) throw new CreationError("conflict");
          return prior;
        }
        return this.session.step(this.transition(owner, taskId, task, prior, command, now), (updated) => {
          const event = goalEvent(command, prior, updated, now);
          return this.session.step(this.records.save(owner, taskId, JSON.stringify(event)), () =>
            this.session.step(this.records.remember(owner, taskId, command.id, request, now), () => event),
          );
        });
      }),
    );
  }

  private transition(
    owner: string,
    taskId: string,
    task: CreationTask,
    prior: CreationGoalEvent | null,
    command: CreationGoalCommand,
    now: number,
  ) {
    if (command.action === "create" && prior?.goal) throw new CreationError("conflict");
    if (!definesGoal(command.action) && command.action !== "clear" && !prior?.goal) throw new CreationError("conflict");
    if (definesGoal(command.action) && task.outputDigest && task.spec.id !== command.id)
      throw new CreationError("conflict");
    if (command.action === "pause") {
      if (task.outputDigest || !["queued", "running", "failed", "cancelled"].includes(task.state))
        throw new CreationError("conflict");
      return this.records.cancel(owner, taskId, now);
    }
    if (command.action === "resume") {
      if (task.artifact) throw new CreationError("conflict");
      if (["failed", "cancelled"].includes(task.state) || (task.state === "committing" && task.failure))
        return this.records.retry(owner, taskId, creationGoalResumeId(command.id), now);
    }
    return task;
  }
}
