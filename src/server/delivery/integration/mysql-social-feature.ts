import type { AsyncStore } from "../../../shared/async-store.js";
import type { SocialWorkflowKind } from "../../../shared/delivery/social.js";
import type { XJsonTransport } from "../adapters/x/http.js";
import type { AsyncSocialSources } from "../social/async-ports.js";
import { MySQLSocialPublicationService } from "../social/mysql-service.js";
import type { SocialAccounts } from "../social/ports.js";
import type { NativeWorkflowPersistence } from "../workflow-storage-port.js";
import { MySQLWorkflowWorker } from "../workflows/mysql-worker.js";
import { createSocialWorkflows } from "./social-workflows.js";

/** Native workflows start only after the caller verifies imports and explicitly starts workers. */
export function createMySQLSocialPublicationFeature(options: {
  workflow: (kind: SocialWorkflowKind) => NativeWorkflowPersistence;
  sources: AsyncSocialSources;
  accounts: AsyncStore<SocialAccounts>;
  transport?: XJsonTransport;
  now?: () => number;
}) {
  const { now, stores, recovery, continuation, bind, wakeKind, start, wake, idle, stop } = createSocialWorkflows({
    ...options,
    mode: "async",
  });
  const service = new MySQLSocialPublicationService(
    options.sources,
    options.accounts,
    stores,
    wakeKind,
    now,
    recovery,
    continuation,
  );
  bind(
    (owner, plan) => service.authorizeExecution(owner, plan),
    (store, handler, report) => new MySQLWorkflowWorker(store, handler, report),
  );
  return { service, recovery, continuation, start, wake, idle, stop };
}
