import { setTimeout } from "node:timers/promises";
import {
  MediaExecutorError,
  type CreationMediaExecutorPort,
  type MediaResult,
} from "../../media-executors/contracts.js";
import { MediaJobLedger, type MediaJobScope, type PendingMediaJob, type ReadyMediaJob } from "./job-ledger.js";

export type { MediaJobScope } from "./job-ledger.js";
export type MediaRecoveryAction = boolean | "cancel";
type Recovery = (scope: MediaJobScope) => MediaRecoveryAction | Promise<MediaRecoveryAction>;

type VersionBackoffState = { attempts: number; nextCheckAt: number };

function recordVersionBackoff(
  map: Map<string, VersionBackoffState>,
  slot: string,
  pollDelayMs: number,
  maxBackoffMs: number,
  now: number,
) {
  const attempts = (map.get(slot)?.attempts ?? 0) + 1;
  const delay = Math.min(maxBackoffMs, Math.max(pollDelayMs, 100) * 2 ** Math.min(attempts - 1, 6));
  map.set(slot, { attempts, nextCheckAt: now + delay });
}

async function dispatchExternalSubmit(
  ledger: MediaJobLedger,
  executors: Pick<CreationMediaExecutorPort, "submit">,
  submitting: Set<string>,
  identity: Pick<PendingMediaJob, "slot" | "signature">,
  scope: MediaJobScope,
  prompt: string,
  signal: AbortSignal,
) {
  submitting.add(identity.slot);
  try {
    return await executors.submit(scope.owner, scope.binding, identity.slot, prompt, signal, scope.projectId);
  } catch (error) {
    if (!signal.aborted && error instanceof MediaExecutorError && error.code === "versionUnavailable") {
      // versionUnavailable is guaranteed pre-dispatch (local catalog check before provider HTTP).
      await ledger.releaseUnsentDispatch(identity);
    } else if (
      !signal.aborted &&
      error instanceof MediaExecutorError &&
      ["authentication", "rateLimited", "notFound", "failed", "invalidInput", "invalidResult"].includes(error.code)
    )
      await ledger.record(identity, { stage: "failed" });
    throw error;
  } finally {
    submitting.delete(identity.slot);
  }
}

/** Only the process holding a durable dispatch claim may submit a paid operation. Recovery only polls known IDs. */
export class CreationMediaJobs {
  private readonly ledger: MediaJobLedger;
  private readonly polling = new Map<string, Promise<void>>();
  private readonly submitting = new Set<string>();
  private readonly saving = new Set<string>();
  private readonly versionBackoff = new Map<string, VersionBackoffState>();
  private recovery?: { controller: AbortController; work: Promise<void> };

  constructor(
    root: string,
    private readonly executors: Pick<CreationMediaExecutorPort, "assertBound" | "submit" | "poll" | "cancel">,
    private readonly pollDelayMs = 1500,
    private readonly now: () => number = Date.now,
    private readonly maxVersionBackoffMs = 60_000,
  ) {
    this.ledger = new MediaJobLedger(root);
  }

  existingId(scope: MediaJobScope, callId: string, prompt: string) {
    return this.ledger.existingId(scope, callId, prompt);
  }

  private async store(identity: Pick<PendingMediaJob, "slot" | "signature">, result: ReadyMediaJob) {
    this.saving.add(identity.slot);
    try {
      await this.ledger.store(identity, result);
    } finally {
      this.saving.delete(identity.slot);
    }
  }

  /** The lookup uses the frozen creation scope and never contacts the worker or provider. */
  async status(scope: MediaJobScope, jobId: string) {
    const identity = await this.ledger.loadReference(scope, jobId);
    if (await this.ledger.receipt(identity, "result")) return "ready" as const;
    if (await this.ledger.receipt(identity, "failed")) return "failed" as const;
    const stopped = await this.ledger.stopped(identity);
    if (stopped) return stopped;
    if (this.saving.has(identity.slot)) return "saving" as const;
    if (this.submitting.has(identity.slot)) return "generating" as const;
    if (await this.ledger.acknowledged(identity, scope))
      return this.versionBackoff.has(identity.slot) ? ("versionUnavailable" as const) : ("generating" as const);
    if (await this.ledger.receipt(identity, "dispatch")) return "awaitingConfirmation" as const;
    if (await this.ledger.receipt(identity, "queued")) return "queued" as const;
    throw new MediaExecutorError("notFound");
  }

  private advance(
    job: PendingMediaJob,
    signal: AbortSignal,
    authorize: () => void | boolean | Promise<void | boolean>,
  ) {
    const active = this.polling.get(job.slot);
    if (active) return active;
    const work = this.poll(job, signal, authorize).finally(() => this.polling.delete(job.slot));
    this.polling.set(job.slot, work);
    return work;
  }

  private async poll(
    job: PendingMediaJob,
    signal: AbortSignal,
    authorize: () => void | boolean | Promise<void | boolean>,
  ) {
    if (
      !(await this.ledger.receipt(job, "result")) &&
      !(await this.ledger.receipt(job, "failed")) &&
      !(await this.ledger.stopped(job))
    ) {
      if ((await authorize()) === false) return;
      signal.throwIfAborted();
      const reply = await this.executors.poll(job.scope.owner, job.scope.binding, job.taskId, signal).catch((error) => {
        if (error instanceof MediaExecutorError && error.code === "stoppedLocally") return;
        if (error instanceof MediaExecutorError && error.code === "versionUnavailable")
          recordVersionBackoff(this.versionBackoff, job.slot, this.pollDelayMs, this.maxVersionBackoffMs, this.now());
        throw error;
      });
      this.versionBackoff.delete(job.slot);
      if (!reply) {
        // Retain the provider receipt before removing this job from the polling queue.
        await this.ledger.record(job, { stage: "pending", taskId: job.taskId });
        await this.ledger.record(job, { stage: "stoppedLocally" });
        await this.ledger.forget(job);
        return;
      }
      if (reply.state === "pending") {
        if (reply.taskId !== job.taskId) throw new MediaExecutorError("invalidResult");
        return;
      }
      if (reply.state === "succeeded") await this.store(job, reply);
      else await this.ledger.record(job, { stage: "failed" });
    }
    await this.ledger.forget(job);
  }

  private async stop(job: PendingMediaJob, signal: AbortSignal, diagnostic: (error: unknown) => void) {
    this.versionBackoff.delete(job.slot);
    if (
      !(await this.ledger.receipt(job, "result")) &&
      !(await this.ledger.receipt(job, "failed")) &&
      !(await this.ledger.stopped(job))
    ) {
      let state: "cancelled" | "stoppedLocally" = "stoppedLocally";
      try {
        const reply = await this.executors.cancel(
          job.scope.owner,
          job.scope.binding,
          job.taskId,
          AbortSignal.any([signal, AbortSignal.timeout(50000)]),
        );
        if (reply.state === "cancelled") state = "cancelled";
      } catch (error) {
        signal.throwIfAborted();
        diagnostic(error);
      }
      await this.ledger.record(job, { stage: state });
    }
    await this.ledger.forget(job);
  }

  start(authorize: Recovery, diagnostic: (error: unknown) => void) {
    if (this.recovery) return;
    const controller = new AbortController();
    const work = this.recover(authorize, diagnostic, controller.signal);
    this.recovery = { controller, work };
  }

  async close() {
    const recovery = this.recovery;
    if (!recovery) return;
    recovery.controller.abort(new MediaExecutorError("unavailable"));
    await recovery.work;
    if (this.recovery === recovery) this.recovery = undefined;
  }

  private async recover(authorize: Recovery, diagnostic: (error: unknown) => void, signal: AbortSignal) {
    while (!signal.aborted) {
      try {
        for (const id of await this.ledger.pendingIds()) {
          if (signal.aborted) return;
          try {
            const job = await this.ledger.readPending(id);
            if (!job || this.polling.has(job.slot)) continue;
            const action = await authorize(job.scope);
            if (action === "cancel") {
              await this.stop(job, signal, diagnostic);
            } else if (action) {
              const backoff = this.versionBackoff.get(job.slot);
              if (backoff && this.now() < backoff.nextCheckAt) continue;
              await this.advance(
                job,
                AbortSignal.any([signal, AbortSignal.timeout(45000)]),
                async () => (await authorize(job.scope)) === true,
              );
            }
          } catch (error) {
            const repeatedVersionError =
              error instanceof MediaExecutorError &&
              error.code === "versionUnavailable" &&
              (this.versionBackoff.get(id)?.attempts ?? 0) > 1;
            if (!signal.aborted && !repeatedVersionError) diagnostic(error);
          }
        }
      } catch (error) {
        if (!signal.aborted) diagnostic(error);
      }
      await setTimeout(this.pollDelayMs, undefined, { signal }).catch(() => {});
    }
  }

  async run(
    scope: MediaJobScope,
    callId: string,
    prompt: string,
    signal: AbortSignal,
    authorize: () => Promise<void>,
    onCreated?: (jobId: string) => void,
  ) {
    const identity = this.ledger.reference(scope, callId, prompt);
    const check = async () => {
      signal.throwIfAborted();
      await authorize();
      signal.throwIfAborted();
    };
    await check();
    let queued = await this.ledger.receipt(identity, "queued");
    if (!queued) {
      await this.executors.assertBound(scope.owner, scope.binding);
      if (!(await this.ledger.record(identity, { stage: "queued", scopeDigest: identity.scopeDigest })))
        queued = await this.ledger.receipt(identity, "queued");
    }
    if (queued?.scopeDigest && queued.scopeDigest !== identity.scopeDigest) throw new MediaExecutorError("conflict");
    if (queued && !queued.scopeDigest) await this.ledger.acknowledged(identity, scope);
    const jobId = await this.ledger.remember(identity);
    onCreated?.(jobId);
    const previous = await this.ledger.result(identity);
    if (previous) return previous;
    await this.ledger.assertRunning(identity);

    let pending = await this.ledger.acknowledged(identity, scope);
    if (!pending) {
      const dispatched = await this.ledger.receipt(identity, "dispatch");
      if (!dispatched) {
        await check();
        await this.executors.assertBound(scope.owner, scope.binding);
      }
      if (dispatched || !(await this.ledger.record(identity, { stage: "dispatch" }))) {
        const done = await this.ledger.result(identity);
        if (done) return done;
        pending = await this.ledger.acknowledged(identity, scope);
        if (!pending) {
          await this.ledger.assertRunning(identity);
          throw new MediaExecutorError("uncertain");
        }
      } else {
        await check();
        const started: MediaResult = await dispatchExternalSubmit(
          this.ledger,
          this.executors,
          this.submitting,
          identity,
          scope,
          prompt,
          signal,
        );
        if (started.state === "succeeded") {
          await this.store(identity, started);
          await check();
          return (await this.ledger.result(identity))!;
        }
        pending = await this.ledger.acknowledge(identity, scope, started.taskId);
      }
    }

    while (!signal.aborted) {
      await check();
      const done = await this.ledger.result(identity);
      if (done) return done;
      await this.ledger.assertRunning(identity);
      await this.advance(pending, signal, check);
      await check();
      const ready = await this.ledger.result(identity);
      if (ready) return ready;
      await this.ledger.assertRunning(identity);
      await setTimeout(this.pollDelayMs, undefined, { signal });
    }
    throw signal.reason;
  }
}
