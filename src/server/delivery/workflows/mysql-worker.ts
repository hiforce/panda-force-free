import type { NativeWorkflowJobs } from "../workflow-storage-port.js";
import type { AsyncWorkflowHandler, AwaitableWorkflowEffects } from "./async-ports.js";
import { mysqlWorkflowEffects } from "./mysql-effects.js";
import { PublicationWorkflowRunner } from "./runner.js";

/** Native workers begin periodic polling only after storage verification. */
export class MySQLWorkflowWorker extends PublicationWorkflowRunner<
  () => void | Promise<void>,
  AwaitableWorkflowEffects
> {
  constructor(store: NativeWorkflowJobs, handler: AsyncWorkflowHandler, report: (code: string) => void) {
    super(
      {
        acquire: () => store.leases.acquire(),
        release: (lease) => store.leases.release(lease),
        heartbeat: (lease) => store.leases.guard(lease, () => {}),
        load: async (lease) => ({ plan: (await store.get(lease.id)).plan, owner: await store.owner(lease.id) }),
        assertContinuing: (lease) => store.cancellations.assertContinuing(lease.id),
        wait: (lease, time) => store.wait(lease, time),
        hasUnsettledEffects: async (lease) =>
          (await store.steps.effective(lease.id)).some((step) => step.outcome === "pending"),
        finish: (lease, phase, receipt, error) => store.finish(lease, phase, receipt, error),
      },
      {
        authorize: (owner, plan) => handler.authorize(owner, plan),
        effects: (owner, plan, lease, authorization) =>
          Promise.resolve(mysqlWorkflowEffects(store, handler, owner, plan, lease, authorization)),
        execute: (owner, plan, effects) => handler.execute(owner, plan, effects),
      },
      report,
    );
  }
}
