import type { SocialWorkflowKind } from "../../../shared/delivery/social.js";
import type { XJsonTransport } from "../adapters/x/http.js";
import type { SocialAccounts, SocialSources } from "../social/ports.js";
import { SocialPublicationService } from "../social/service.js";
import type { WorkflowPersistence } from "../workflow-storage-port.js";
import { WorkflowWorker } from "../workflows/worker.js";
import { createSocialWorkflows } from "./social-workflows.js";

export function createSocialPublicationFeature(options: {
  workflow: (kind: SocialWorkflowKind, now: () => number) => WorkflowPersistence;
  sources: SocialSources;
  accounts: SocialAccounts;
  transport?: XJsonTransport;
  now?: () => number;
}) {
  const { now, stores, recovery, continuation, bind, wakeKind, wake, idle, stop } = createSocialWorkflows({
    ...options,
    mode: "sync",
  });
  const service = new SocialPublicationService(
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
    (store, handler, report) => new WorkflowWorker(store, handler, report),
  );
  wake();
  return { service, recovery, continuation, wake, idle, stop };
}
