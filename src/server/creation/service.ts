import { CreationError } from "./contracts.js";
import type { CreationOperationScope } from "./ports.js";
import { CreationTaskCommands, type CreationCommandPorts } from "./task-commands.js";
import { CreationTaskQueries, type CreationQueryPorts } from "./task-queries.js";

/** Reads and writes share one drain barrier before the backing store can close. */
class CreationServiceScope implements CreationOperationScope {
  private closed = false;
  private readonly pending = new Set<Promise<unknown>>();

  using<T>(work: () => Promise<T>) {
    if (this.closed) return Promise.reject(new CreationError("unavailable"));
    const result = Promise.resolve().then(work);
    this.pending.add(result);
    return result.finally(() => this.pending.delete(result));
  }

  async close() {
    this.closed = true;
    await Promise.allSettled([...this.pending]);
  }
}

/** HTTP and CLI adapters see the same authorized task operations and shutdown boundary. */
export function createCreationService(options: CreationQueryPorts & CreationCommandPorts) {
  const scope = new CreationServiceScope();
  const queries = new CreationTaskQueries(scope, options);
  const commands = new CreationTaskCommands(scope, options);
  return {
    options: queries.options.bind(queries),
    notifications: queries.notifications.bind(queries),
    readNotification: queries.readNotification.bind(queries),
    rounds: queries.rounds.bind(queries),
    clearHistory: queries.clearHistory.bind(queries),
    list: queries.list.bind(queries),
    detail: queries.detail.bind(queries),
    submit: commands.submit.bind(commands),
    goal: commands.goal.bind(commands),
    followUp: commands.followUp.bind(commands),
    message: commands.message.bind(commands),
    cancel: commands.cancel.bind(commands),
    retry: commands.retry.bind(commands),
    answer: commands.answer.bind(commands),
    close: scope.close.bind(scope),
  };
}

export type CreationService = ReturnType<typeof createCreationService>;
