import { isMetadataPending } from "../../../shared/async-value.js";
import type { JsonValue, WorkflowPlan } from "../../../shared/delivery/workflow.js";
import { DeliveryError } from "../errors.js";
import { maintainPublicationLease, PublicationWorkerLoop } from "../worker-loop.js";
import type { PublicationLease } from "../storage/lease-contract.js";
import { WorkflowDeferred } from "./errors.js";

type WorkResult<T> = T | Promise<T>;
type WorkflowExecution = { plan: WorkflowPlan; owner: string };
type FinishPhase = "completed" | "needsAttention" | "failed";

interface WorkflowWorkerStore {
  acquire(): WorkResult<PublicationLease | null>;
  release?(lease: PublicationLease): WorkResult<unknown>;
  heartbeat(lease: PublicationLease): WorkResult<unknown>;
  load(lease: PublicationLease): WorkResult<WorkflowExecution>;
  /** SQLite keeps metadata read failures outside the leased execution policy. */
  readBeforeHeartbeat?(lease: PublicationLease): WorkflowExecution;
  assertContinuing(lease: PublicationLease): WorkResult<unknown>;
  wait(lease: PublicationLease, until: number): WorkResult<unknown>;
  hasUnsettledEffects(lease: PublicationLease): WorkResult<boolean>;
  finish(lease: PublicationLease, phase: FinishPhase, receipt: JsonValue, error: string | null): WorkResult<unknown>;
}

interface WorkflowExecutionHandler<Authorization, Effects> {
  authorize(owner: string, plan: WorkflowPlan): WorkResult<Authorization>;
  effects(
    owner: string,
    plan: WorkflowPlan,
    lease: PublicationLease,
    authorization: Authorization,
  ): WorkResult<Effects>;
  execute(owner: string, plan: WorkflowPlan, effects: Effects): Promise<JsonValue>;
}

/** The lease lifecycle is independent from the transaction policy used for individual effects. */
export class PublicationWorkflowRunner<Authorization, Effects> extends PublicationWorkerLoop {
  constructor(
    private readonly store: WorkflowWorkerStore,
    private readonly handler: WorkflowExecutionHandler<Authorization, Effects>,
    report: (code: string) => void,
    autoPoll = false,
  ) {
    super(report, autoPoll);
  }

  protected async drain() {
    while (!this.stopped) {
      const claim = this.store.acquire();
      const lease = isMetadataPending(claim) ? await claim : claim;
      if (!lease) return;
      if (this.stopped) {
        await this.store.release?.(lease);
        return;
      }
      const initial = this.store.readBeforeHeartbeat?.(lease);
      const stopHeartbeat = maintainPublicationLease(() => this.store.heartbeat(lease));
      try {
        const { owner, plan } = initial ?? (await this.store.load(lease));
        const continuing = this.store.assertContinuing(lease);
        if (isMetadataPending(continuing)) await continuing;
        const authorization = await this.handler.authorize(owner, plan);
        const bound = this.handler.effects(owner, plan, lease, authorization);
        const effects = isMetadataPending(bound) ? await bound : bound;
        const receipt = await this.handler.execute(owner, plan, effects);
        const finish = this.store.finish(lease, "completed", receipt, null);
        if (isMetadataPending(finish)) await finish;
      } catch (error) {
        await this.fail(lease, error);
      } finally {
        const stopping = stopHeartbeat();
        if (stopping) await stopping;
      }
    }
  }

  private async fail(lease: PublicationLease, error: unknown) {
    if (error instanceof DeliveryError && error.code === "leaseLost") return;
    let failure = error;
    if (error instanceof WorkflowDeferred) {
      try {
        const waiting = this.store.wait(lease, error.until);
        if (isMetadataPending(waiting)) await waiting;
        return;
      } catch (waitError) {
        failure = waitError;
      }
    }
    const code =
      failure instanceof DeliveryError && /^[a-z][a-zA-Z0-9]{0,80}$/.test(failure.code)
        ? failure.code
        : "deliveryFailed";
    try {
      const status = this.store.hasUnsettledEffects(lease);
      const pending = isMetadataPending(status) ? await status : status;
      const finished = this.store.finish(lease, pending ? "needsAttention" : "failed", null, code);
      if (isMetadataPending(finished)) await finished;
    } catch {
      await this.report("leaseLost");
    }
  }
}
