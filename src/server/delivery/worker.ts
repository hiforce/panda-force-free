import { isMetadataPending, mapMetadata } from "../../shared/async-value.js";
import type { AwaitableStore } from "../../shared/async-store.js";
import type { SitePublicationPlan } from "../../shared/delivery/contracts.js";
import { DeliveryError, PublicationEffectError } from "./errors.js";
import type { PublicationGate, SiteDeliveryAdapter } from "./ports.js";
import type {
  NativeSitePublicationJobs,
  SitePublicationAuthorization,
  SitePublicationJobs,
} from "./site-storage-port.js";
import type { PublicationLease } from "./storage/lease-contract.js";
import { requireSynchronousPublicationValue } from "./synchronous-guard.js";
import { verifiedArtifact } from "./validation.js";
import { maintainPublicationLease, PublicationWorkerLoop } from "./worker-loop.js";

interface SiteJobRecords extends AwaitableStore<Omit<SitePublicationJobs, "guard">> {
  releaseLease?(lease: PublicationLease): Promise<void>;
}

interface SiteWorkerStorage {
  records: SiteJobRecords;
  guard<T>(lease: PublicationLease, work: () => T | Promise<T>): T | Promise<T>;
  mode: "sync" | "async";
}

type SiteAdapter = (owner: string, plan: SitePublicationPlan) => SiteDeliveryAdapter;
type AuthorizeSite = (
  owner: string,
  plan: SitePublicationPlan,
  checkOnly?: boolean,
) => Promise<SitePublicationAuthorization>;

class SitePublicationWorker extends PublicationWorkerLoop {
  constructor(
    private readonly storage: SiteWorkerStorage,
    private readonly adapter: SiteAdapter,
    private readonly authorize: AuthorizeSite,
    report: (code: string) => void,
  ) {
    const synchronous = storage.mode === "sync";
    super(report, synchronous, !synchronous);
  }

  protected async drain() {
    const { records } = this.storage;
    const expired = records.expire();
    if (isMetadataPending(expired)) await expired;
    while (!this.stopped) {
      const claimed = records.acquire();
      const lease = isMetadataPending(claimed) ? await claimed : claimed;
      if (!lease) return;
      if (this.stopped) {
        await records.releaseLease?.(lease);
        return;
      }
      await this.execute(lease);
    }
  }

  private load(lease: PublicationLease) {
    const { records } = this.storage;
    return mapMetadata(records.get(lease.id), ({ plan, job }) =>
      mapMetadata(records.owner(lease.id), (owner) => ({ plan, job, owner })),
    );
  }

  private async execute(lease: PublicationLease) {
    const { records, mode } = this.storage;
    const synchronous = mode === "sync";
    // SQLite reports metadata read failures to the drain without touching the claimed job.
    const initial = synchronous ? requireSynchronousPublicationValue(this.load(lease)) : undefined;
    let activation = lease.checkOnly || (initial ? initial.job.step === "activating" : lease.resumed);
    const stopHeartbeat = maintainPublicationLease(() => this.storage.guard(lease, () => {}), !synchronous);
    try {
      const { plan, job, owner } = initial ?? (await this.load(lease));
      activation ||= job.step === "activating";
      const adapter = this.adapter(owner, plan);
      const inspect = (lease.checkOnly && !lease.cleanup) || (lease.resumed && adapter.recovery === "inspect-only");
      if (inspect) activation = true;
      const assertCurrent = await this.authorize(owner, plan, lease.checkOnly || inspect);
      const verified = assertCurrent();
      if (isMetadataPending(verified)) await verified;
      const loaded = records.snapshot(plan.id);
      const artifact = verifiedArtifact(isMetadataPending(loaded) ? await loaded : loaded);
      if (inspect) {
        const receipt = await adapter.reconcile(plan, artifact);
        const finished = records.finish(
          lease,
          receipt ? "published" : "needsAttention",
          receipt,
          receipt ? null : "outcomeUnknown",
        );
        if (isMetadataPending(finished)) await finished;
        return;
      }
      const gate = this.gate(lease, assertCurrent, () => {
        activation = true;
      });
      if (lease.cleanup && !adapter.recover) throw new DeliveryError("conflict", 409);
      const receipt = await (lease.cleanup
        ? adapter.recover!(plan, artifact, gate)
        : adapter.deliver(plan, artifact, gate));
      const finished = records.finish(lease, "published", receipt, null);
      if (isMetadataPending(finished)) await finished;
    } catch (error) {
      if (error instanceof DeliveryError && error.code === "leaseLost") return;
      const code = error instanceof DeliveryError ? error.code : "deliveryFailed";
      try {
        const uncertain = error instanceof PublicationEffectError ? error.outcome === "unknown" : activation;
        const finished = records.finish(lease, uncertain ? "needsAttention" : "failed", null, code);
        if (isMetadataPending(finished)) await finished;
      } catch {
        const reported = this.report("leaseLost");
        if (!synchronous && isMetadataPending(reported)) await reported;
      }
    } finally {
      const stopping = stopHeartbeat();
      if (stopping) await stopping;
    }
  }

  private gate(
    lease: PublicationLease,
    assertCurrent: SitePublicationAuthorization,
    activating: () => void,
  ): PublicationGate {
    const { records } = this.storage;
    return {
      fence: lease.fence,
      run: (step, operation) =>
        mapMetadata(records.step(lease, step), () => {
          if (step === "activating") activating();
          return this.storage.guard(lease, () => mapMetadata(assertCurrent(), operation));
        }),
      remote: async (step, name, operation) => {
        const intent = this.storage.guard(lease, () =>
          mapMetadata(assertCurrent(), () =>
            mapMetadata(records.step(lease, step), () => records.remoteIntent(lease, name)),
          ),
        );
        const effect = isMetadataPending(intent) ? await intent : intent;
        activating();
        // Dispatch only after the durable intent. A lost reply leaves it unresolved for inspection.
        const result = await operation();
        const acknowledged = records.remoteAcknowledged(lease, effect);
        if (isMetadataPending(acknowledged)) await acknowledged;
        return result;
      },
    };
  }
}

/** SQLite requires a synchronous guard for changes under a lease. */
export class PublicationWorker extends SitePublicationWorker {
  constructor(
    store: SitePublicationJobs,
    adapter: SiteAdapter,
    authorize: (owner: string, plan: SitePublicationPlan, checkOnly?: boolean) => Promise<() => void>,
    report: (code: string) => void,
  ) {
    super(
      {
        records: store,
        guard: (lease, work) => store.guard(lease, () => requireSynchronousPublicationValue(work())),
        mode: "sync",
      },
      adapter,
      async (owner, plan, checkOnly) => {
        const assertCurrent = await authorize(owner, plan, checkOnly);
        return () => requireSynchronousPublicationValue(assertCurrent());
      },
      report,
    );
  }
}

/** MySQL owns delayed claims and awaits the whole guard within its transaction. */
export class MySQLPublicationWorker extends SitePublicationWorker {
  constructor(
    store: NativeSitePublicationJobs,
    adapter: SiteAdapter,
    authorize: AuthorizeSite,
    report: (code: string) => void,
  ) {
    super(
      { records: store, guard: (lease, work) => store.guard(lease, work), mode: "async" },
      adapter,
      authorize,
      report,
    );
  }
}
