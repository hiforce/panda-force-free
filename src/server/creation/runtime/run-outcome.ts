import type { ApplicationToolEngine } from "../../../shared/engine/application-tools.js";
import {
  CreationError,
  CreationWriteError,
  type CreationContextReceipt,
  type CreationFailure,
  type CreationLease,
  type CreationTask,
} from "../contracts.js";
import type { CreationResult } from "../ports.js";
import type { CreationScheduling } from "./contracts.js";

type ExecutionResult = {
  status: Awaited<ReturnType<ApplicationToolEngine["run"]>>["status"];
  reply: string | undefined;
  context?: CreationContextReceipt;
};

interface CreationRunOutputState {
  get(owner: string, id: string): CreationResult<Pick<CreationTask, "artifact" | "outputDigest">>;
}

function engineFailure(error: unknown): CreationFailure {
  if (error instanceof CreationWriteError) return error.failure;
  if (error instanceof CreationError && error.code === "notFound") return "targetChanged";
  if (error instanceof Error && "code" in error) {
    if (error.code === "APPLICATION_ENGINE_DEADLINE") return "timedOut";
    if (error.code === "APPLICATION_ENGINE_INACTIVE") return "inactive";
  }
  return "interrupted";
}

/** Settlements remain fenced by the store's lease. An uncertain store result is handled by lease recovery. */
export class CreationRunOutcome {
  constructor(
    private readonly tasks: CreationRunOutputState,
    private readonly queue: Pick<CreationScheduling, "release" | "fail" | "reply">,
    private readonly authorize: (owner: string, projectId: string) => Promise<void>,
    private readonly now: () => number,
  ) {}

  async engineFailed(lease: CreationLease, shutdown: AbortSignal, signal: AbortSignal, error: unknown) {
    if (!shutdown.aborted && error instanceof CreationError && error.code === "leaseLost") return;
    await this.failOrRelease(lease, shutdown, signal, engineFailure(error));
  }

  async complete(
    lease: CreationLease,
    project: string,
    shutdown: AbortSignal,
    signal: AbortSignal,
    result: ExecutionResult,
    flush: () => Promise<void>,
  ) {
    if (shutdown.aborted) {
      await this.queue.release(lease, this.now());
      return;
    }
    let current: Awaited<ReturnType<CreationRunOutputState["get"]>>;
    try {
      current = await this.tasks.get(lease.owner, lease.taskId);
    } catch (error) {
      if (!shutdown.aborted) throw error;
      await this.queue.release(lease, this.now());
      return;
    }
    if (current.artifact || current.outputDigest) return;

    let failure: CreationFailure = result.status === "completed" ? "invalidOutput" : "interrupted";
    if (result.status === "completed" && result.reply && !signal.aborted && !shutdown.aborted) {
      await flush();
      if (!signal.aborted && !shutdown.aborted) {
        const authorized = await this.canReply(lease.owner, project);
        if (!authorized) failure = "targetChanged";
        else if (
          !signal.aborted &&
          !shutdown.aborted &&
          (await this.queue.reply(lease, result.reply, this.now(), result.context))
        )
          return;
      }
    }
    await this.failOrRelease(lease, shutdown, signal, failure);
  }

  private async failOrRelease(
    lease: CreationLease,
    shutdown: AbortSignal,
    signal: AbortSignal,
    failure: CreationFailure,
  ) {
    if (shutdown.aborted) {
      await this.queue.release(lease, this.now());
      return;
    }
    if (signal.aborted && signal.reason instanceof CreationError && signal.reason.code === "leaseLost") return;
    if (signal.aborted && signal.reason instanceof CreationWriteError && signal.reason.failure === "imageCapacity") {
      await this.queue.fail(lease, "imageCapacity", this.now());
      return;
    }
    const abortFailure =
      signal.reason instanceof CreationError && signal.reason.code === "invalidOutput"
        ? "invalidOutput"
        : "interrupted";
    await this.queue.fail(lease, signal.aborted ? abortFailure : failure, this.now());
  }

  private async canReply(owner: string, project: string) {
    try {
      await this.authorize(owner, project);
      return true;
    } catch (error) {
      if (error instanceof CreationError && error.code === "notFound") return false;
      throw error;
    }
  }
}
