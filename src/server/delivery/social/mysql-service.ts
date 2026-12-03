import type { AsyncStore } from "../../../shared/async-store.js";
import type { SocialWorkflowKind } from "../../../shared/delivery/social.js";
import type { NativeWorkflowPlanRecords } from "../workflow-storage-port.js";
import type { AsyncSocialSources } from "./async-ports.js";
import type { SocialContinuationService } from "./continuation.js";
import type { SocialRecoveryService } from "./recovery.js";
import type { SocialAccounts } from "./ports.js";
import { SocialPublicationWorkflows, type SocialWorkflowStore } from "./workflows.js";

function mysqlWorkflow(kind: SocialWorkflowKind, repository: NativeWorkflowPlanRecords): SocialWorkflowStore {
  return {
    kind,
    owned: (owner, id) => repository.owned(owner, id),
    list: (owner, space, project) => repository.list(owner, space, project),
    queueState: (owner, id, fingerprint, resume) => repository.queueState(owner, id, fingerprint, resume),
    prepare: (owner, identity, input, authorize) =>
      repository.transaction(async () => {
        await authorize();
        return repository.prepare(owner, identity, input);
      }),
    queue: (owner, id, fingerprint, authorize, resume, confirmation) =>
      repository.queue(owner, id, fingerprint, authorize, resume, confirmation),
    cancel: (owner, id, authorize) =>
      repository.transaction(async () => {
        await authorize();
        return repository.cancel(owner, id);
      }),
  };
}

export class MySQLSocialPublicationService extends SocialPublicationWorkflows {
  constructor(
    sources: AsyncSocialSources,
    accounts: AsyncStore<SocialAccounts>,
    stores: ReadonlyMap<SocialWorkflowKind, NativeWorkflowPlanRecords>,
    wake: (kind: SocialWorkflowKind) => void,
    now = Date.now,
    readonly recovery?: SocialRecoveryService,
    readonly continuation?: SocialContinuationService,
  ) {
    super(
      sources,
      accounts,
      new Map(Array.from(stores, ([kind, store]) => [kind, mysqlWorkflow(kind, store)])),
      wake,
      now,
    );
  }
}
