import type { PublicationLease } from "../storage/lease-contract.js";
import type { WorkflowJobs } from "../workflow-storage-port.js";
import { workflowEffects } from "./effects.js";
import type { WorkflowEffects, WorkflowHandler } from "./ports.js";
import { PublicationWorkflowRunner } from "./runner.js";

/** Binds the SQLite effect and receipt transactions to the shared worker lifecycle. */
export class WorkflowWorker extends PublicationWorkflowRunner<() => void, WorkflowEffects> {
  constructor(store: WorkflowJobs, handler: WorkflowHandler, report: (code: string) => void) {
    const load = (lease: PublicationLease) => ({ plan: store.get(lease.id).plan, owner: store.owner(lease.id) });
    super(
      {
        acquire: () => store.leases.acquire(),
        heartbeat: (lease) => store.leases.guard(lease, () => {}),
        load,
        readBeforeHeartbeat: load,
        assertContinuing: (lease) => store.cancellations.assertContinuing(lease.id),
        wait: (lease, time) => store.wait(lease, time),
        hasUnsettledEffects: (lease) => store.steps.effective(lease.id).some((step) => step.outcome === "pending"),
        finish: (lease, phase, receipt, error) => store.finish(lease, phase, receipt, error),
      },
      {
        authorize: (owner, plan) => handler.authorize(owner, plan),
        effects: (owner, plan, lease, authorization) =>
          workflowEffects(store, handler, owner, plan, lease, authorization),
        execute: (owner, plan, effects) => handler.execute(owner, plan, effects),
      },
      report,
      true,
    );
  }
}
