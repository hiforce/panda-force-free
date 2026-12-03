import type { WorkflowPlan } from "../../../shared/delivery/workflow.js";
import type { SocialWorkflowKind } from "../../../shared/delivery/social.js";
import type { WorkflowPlanRecords } from "../workflow-storage-port.js";
import type { SocialContinuationService } from "./continuation.js";
import type { SocialAccounts, SocialSources } from "./ports.js";
import type { SocialRecoveryService } from "./recovery.js";
import { SocialPublicationWorkflows, type SocialWorkflowStore } from "./workflows.js";
import { requireSynchronousPublicationValue } from "../synchronous-guard.js";

function sqliteWorkflow(kind: SocialWorkflowKind, repository: WorkflowPlanRecords): SocialWorkflowStore {
  return {
    kind,
    owned: (owner, id) => repository.owned(owner, id),
    list: (owner, space, project) => repository.list(owner, space, project),
    queueState: (owner, id, fingerprint, resume) => repository.queueState(owner, id, fingerprint, resume),
    prepare: (owner, identity, input, authorize) =>
      repository.transaction(() => {
        requireSynchronousPublicationValue(authorize());
        return repository.prepare(owner, identity, input);
      }),
    queue: (owner, id, fingerprint, authorize, resume, confirmation) =>
      repository.queue(
        owner,
        id,
        fingerprint,
        () => requireSynchronousPublicationValue(authorize()),
        resume,
        confirmation,
      ),
    cancel: (owner, id, authorize) =>
      repository.transaction(() => {
        requireSynchronousPublicationValue(authorize());
        return repository.cancel(owner, id);
      }),
  };
}

export class SocialPublicationService extends SocialPublicationWorkflows {
  constructor(
    sources: SocialSources,
    accounts: SocialAccounts,
    stores: ReadonlyMap<SocialWorkflowKind, WorkflowPlanRecords>,
    wake: (kind: SocialWorkflowKind) => void,
    now = Date.now,
    readonly recovery?: SocialRecoveryService,
    readonly continuation?: SocialContinuationService,
  ) {
    super(
      sources,
      accounts,
      new Map(Array.from(stores, ([kind, store]) => [kind, sqliteWorkflow(kind, store)])),
      wake,
      now,
    );
  }

  override async assert(owner: string, plan: WorkflowPlan) {
    const guard = await super.assert(owner, plan);
    return () => requireSynchronousPublicationValue(guard());
  }

  override async authorizeExecution(owner: string, plan: WorkflowPlan) {
    const guard = await super.authorizeExecution(owner, plan);
    return () => requireSynchronousPublicationValue(guard());
  }
}
