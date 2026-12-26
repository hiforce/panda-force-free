import type { CreationInputs } from "../input.js";
import type { CreationQuestions } from "../questions/service.js";
import type { CreationClaim, CreationEngines, CreationRunPermit, CreationRunTasks } from "./contracts.js";
import { CreationWriteError, CreationError, type CreationLease } from "../contracts.js";
import { creationRunInput } from "../run-input.js";
import type { CreationProgressStore } from "../ports.js";
import { creationDialogue } from "./dialogue.js";
import { CreationRunSteering } from "./steering.js";
import type { CreationExecutionTools } from "./execution-tools.js";
import { CreationRunProgress } from "./progress.js";
import type { CreationRunOutcome } from "./run-outcome.js";
import type { EngineQuestion } from "../../../shared/engine/questions.js";

interface CreationWorkerOptions {
  tasks: Pick<CreationRunTasks, "get" | "heartbeat">;
  outcome: CreationRunOutcome;
  inputs: CreationInputs;
  tooling: CreationExecutionTools;
  questions: CreationQuestions;
  engines: CreationEngines;
  authorize: (owner: string, projectId: string) => Promise<void>;
  now: () => number;
  leaseMs: number;
  diagnostic: (error: unknown) => void;
  progress?: CreationProgressStore;
  userMessages?: import("../messages/service.js").CreationMessages;
  goals?: import("../goals/contracts.js").CreationGoalStore;
  workspaces?: import("../workspaces.js").CreationWorkspaces;
}

/** One leased execution joins immutable input, scoped tools and an engine; durable state owns the outcome. */
export class CreationWorker {
  constructor(private readonly options: CreationWorkerOptions) {}

  async run(claim: CreationClaim, shutdown: AbortSignal, permit: CreationRunPermit) {
    const { tasks, now, leaseMs, diagnostic, userMessages, goals, outcome } = this.options;
    const lease = { ...claim.lease },
      controller = new AbortController(),
      signal = controller.signal;
    let maintenance: Promise<void> | null = null;
    const progress = new CreationRunProgress(lease, this.options.progress, now, diagnostic);
    const steering = new CreationRunSteering(lease, signal, userMessages, goals, diagnostic);
    const abort = () => controller.abort(shutdown.reason),
      maintain = async () => {
        try {
          const current = await tasks.get(lease.owner, lease.taskId);
          if (current.cancelRequested || current.generation !== lease.generation || current.state === "cancelled")
            throw new CreationError("leaseLost");
          if (current.artifact || current.outputDigest) return;
          await tasks.heartbeat(lease, now(), leaseMs);
        } catch (error) {
          if (!shutdown.aborted && !(error instanceof CreationError && error.code === "leaseLost")) diagnostic(error);
          controller.abort(error);
        }
      };
    shutdown.addEventListener("abort", abort, { once: true });
    if (shutdown.aborted) abort();
    const heartbeat = setInterval(
      () => {
        if (!maintenance)
          maintenance = maintain().finally(() => {
            maintenance = null;
          });
      },
      Math.max(100, Math.floor(leaseMs / 3)),
    );
    heartbeat.unref();
    try {
      let execution: Awaited<ReturnType<CreationWorker["execute"]>>;
      try {
        execution = await this.execute(claim, lease, controller, permit, progress, steering);
      } catch (error) {
        if (!signal.aborted) diagnostic(error);
        await outcome.engineFailed(lease, shutdown, signal, error);
        return;
      }
      await outcome.complete(lease, claim.task.spec.projectId, shutdown, signal, execution, () => progress.flush());
    } finally {
      clearInterval(heartbeat);
      steering.stop();
      await maintenance;
      await progress.flush();
      await steering.drain();
      await progress.drain();
      shutdown.removeEventListener("abort", abort);
      controller.abort(new Error("Creation execution closed"));
      permit.close();
    }
  }

  private async execute(
    claim: CreationClaim,
    lease: CreationLease,
    controller: AbortController,
    permit: CreationRunPermit,
    progress: CreationRunProgress,
    steering: CreationRunSteering,
  ) {
    const { authorize, inputs, workspaces, questions, goals, engines, tooling } = this.options;
    const signal = controller.signal;
    let waiting = 0;
    signal.throwIfAborted();
    await authorize(lease.owner, claim.task.spec.projectId);
    await progress.record("preparing");
    const input = await inputs.read(claim.task.spec),
      directory = await workspaces?.open(claim.task.spec),
      history = await questions.history(lease.owner, lease.taskId),
      initialGoal = await goals?.read(lease.owner, lease.taskId),
      engine = engines.select(input.profile, lease.owner),
      dialogue = creationDialogue(input.dialogue === true, () => controller.abort(new CreationError("invalidOutput"))),
      scoped = await tooling.open(lease, claim.task.spec, input, signal, dialogue, () =>
        controller.abort(new CreationWriteError("imageCapacity", undefined)),
      ),
      ask = async (scope: { sessionId: string; runId: string }, values: EngineQuestion[]) => {
        const bound = scoped.binding(scope);
        if (!waiting++) permit.suspend();
        try {
          await progress.record("waiting");
          const answer = await questions.ask(bound, values, signal);
          await progress.record("answered");
          return answer;
        } finally {
          if (!--waiting && !signal.aborted) await permit.resume(signal);
        }
      };
    signal.throwIfAborted();
    if (engine.id !== input.profile.engineId) throw new CreationError("unavailable");
    const result = await engine.run(
      {
        projectId: claim.task.spec.projectId,
        ...creationRunInput(tooling.guidance, input, history, tooling.hasDestinations, tooling.hasDirectories),
        tools: scoped.definitions,
      },
      {
        signal,
        ...(directory ? { directory } : {}),
        ...(scoped.nativeFiles ? { nativeFiles: scoped.nativeFiles } : {}),
        started: async (scope) => {
          await scoped.started(scope);
          await progress.record("started");
        },
        message: (text) => progress.message(text, () => !!dialogue.answer()),
        event: (event) => progress.visible(event, () => !!dialogue.answer()),
        control: (control) => steering.start(control, initialGoal?.at ?? 0),
        call: (call) => scoped.call(call, ask, () => progress.record("saving")),
        question: ask,
      },
    );
    if (result.status === "completed" && dialogue.delivering() && !signal.aborted) await scoped.saveSingleImage?.();
    const reply = dialogue.answer();
    return { status: result.status, reply: reply?.text, context: reply?.context };
  }
}
