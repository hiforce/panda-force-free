import type { AwaitableStore } from "../../../shared/async-store.js";
import type { WorkflowLineageRecords, WorkflowPlanRecords } from "../workflow-storage-port.js";
import type { JsonValue } from "../../../shared/delivery/workflow.js";
import type { AsyncSocialGuard, AsyncSocialSources } from "./async-ports.js";
import { recoveryAuthorization, type RecoveryAccounts, type RecoveryStorageMode } from "./recovery-authorization.js";
import { socialPayload } from "./payload.js";
import { boundSocialTarget } from "./target-binding.js";
import { DeliveryError } from "../errors.js";

type ContinuationStore = AwaitableStore<Pick<WorkflowPlanRecords, "owned">> & {
  lineage: AwaitableStore<WorkflowLineageRecords<AsyncSocialGuard>>;
};

/** Renew immutable reviewed content under a current grant, without dispatching any remote operation. */
export class SocialContinuationService {
  constructor(
    private sources: Pick<AsyncSocialSources, "authorize">,
    private accounts: RecoveryAccounts,
    private store: (kind: unknown) => ContinuationStore,
    private mode: RecoveryStorageMode,
  ) {}
  async prepare(owner: string, input: Record<string, unknown>) {
    input = { ...input };
    if (
      Object.keys(input).some(
        (key) => !["id", "kind", "fingerprint", "stateToken", "successorId", "acceptContinuation"].includes(key),
      ) ||
      typeof input.id !== "string" ||
      typeof input.successorId !== "string" ||
      ![input.id, input.successorId].every((id) => /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(id)) ||
      typeof input.stateToken !== "string" ||
      !/^[a-f0-9]{64}$/.test(input.stateToken) ||
      typeof input.fingerprint !== "string" ||
      input.acceptContinuation !== true
    )
      throw new DeliveryError("invalidInput");
    const store = this.store(input.kind),
      parent = await store.owned(owner, input.id),
      original = socialPayload(parent.plan);
    if (parent.plan.fingerprint !== input.fingerprint) throw new DeliveryError("conflict", 409);
    const target = boundSocialTarget(original.target, await this.accounts.target(owner, original.target.id)),
      payload = { ...original, target };
    const sourceGuard = await this.sources.authorize(
      owner,
      original.source,
      parent.plan.projectId,
      parent.plan.spaceId,
    );
    const authorize = recoveryAuthorization(
      this.mode,
      this.accounts,
      sourceGuard,
      owner,
      target,
      original.media?.length ? "media" : undefined,
    );
    return store.lineage.create(
      owner,
      parent.plan.id,
      input.stateToken,
      {
        id: input.successorId,
        projectId: parent.plan.projectId,
        spaceId: parent.plan.spaceId,
        connectionId: parent.plan.connectionId,
        payload: payload as unknown as JsonValue,
        ...(parent.plan.sourceProjectId === undefined ? {} : { sourceProjectId: parent.plan.sourceProjectId }),
      },
      authorize,
    );
  }
}
