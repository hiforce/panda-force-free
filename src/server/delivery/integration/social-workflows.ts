import type { AwaitableStore } from "../../../shared/async-store.js";
import type { SocialWorkflowKind } from "../../../shared/delivery/social.js";
import { XPublicationClient } from "../adapters/x/client.js";
import { XPublicationHttp, type XJsonTransport } from "../adapters/x/http.js";
import { XMediaClient } from "../adapters/x/media-client.js";
import { XPublicationMedia } from "../adapters/x/media-workflow.js";
import { XRecoveryClient } from "../adapters/x/recovery-client.js";
import { XPublicationWorkflow } from "../adapters/x/workflow.js";
import { DeliveryError } from "../errors.js";
import type { AsyncSocialSources } from "../social/async-ports.js";
import { SocialContinuationService } from "../social/continuation.js";
import { socialKinds } from "../social/payload.js";
import type { SocialAccounts } from "../social/ports.js";
import { SocialRecoveryService } from "../social/recovery.js";
import type { RecoveryStorageMode } from "../social/recovery-authorization.js";
import type { NativeWorkflowPersistence, WorkflowPersistence } from "../workflow-storage-port.js";

type PublicationWorker = {
  start(): void;
  wake(): void;
  idle(): Promise<void>;
  stop(): Promise<void>;
};

interface SocialWorkflowOptions<Store> {
  mode: RecoveryStorageMode;
  workflow(kind: SocialWorkflowKind, now: () => number): Store;
  sources: AsyncSocialSources;
  accounts: AwaitableStore<SocialAccounts>;
  transport?: XJsonTransport;
  now?: () => number;
}

export function createSocialWorkflows<Store extends WorkflowPersistence | NativeWorkflowPersistence>(
  options: SocialWorkflowOptions<Store>,
) {
  const { sources, accounts, mode } = options;
  const now = options.now ?? Date.now;
  const transport = options.transport ?? new XPublicationHttp();
  const stores = new Map(socialKinds.map((kind) => [kind, options.workflow(kind, now)]));
  const workers = new Map<SocialWorkflowKind, PublicationWorker>();
  const getStore = (kind: unknown) => {
    const store = stores.get(kind as SocialWorkflowKind);
    if (!store) throw new DeliveryError("invalidInput");
    return store;
  };
  return {
    stores,
    now,
    recovery: new SocialRecoveryService(sources, accounts, getStore, new XRecoveryClient(transport, now), mode),
    continuation: new SocialContinuationService(sources, accounts, getStore, mode),
    bind(
      authorize: XPublicationWorkflow["authorize"],
      createWorker: (store: Store, handler: XPublicationWorkflow, report: (code: string) => void) => PublicationWorker,
    ) {
      const media = new XPublicationMedia(sources, accounts, new XMediaClient(transport, now), now);
      const handler = new XPublicationWorkflow(
        accounts,
        new XPublicationClient(transport, now),
        authorize,
        sources,
        media,
        now,
      );
      for (const [kind, store] of stores)
        workers.set(
          kind,
          createWorker(store, handler, (code) => console.warn("[social-publication]", code)),
        );
    },
    wakeKind(kind: SocialWorkflowKind) {
      workers.get(kind)?.wake();
    },
    wake() {
      for (const worker of workers.values()) worker.wake();
    },
    start() {
      for (const worker of workers.values()) worker.start();
    },
    async idle() {
      await Promise.all([...workers.values()].map((worker) => worker.idle()));
    },
    async stop() {
      await Promise.all([...workers.values()].map((worker) => worker.stop()));
    },
  };
}
