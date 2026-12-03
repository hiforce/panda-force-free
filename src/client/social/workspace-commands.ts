import type { WorkflowRecord } from "../../shared/delivery/workflow.js";
import { socialApi } from "./api.js";
import { recoveryAction } from "./recovery-controls.js";

/** A failed or uncertain submission keeps its operation ID for an explicit retry. */
export function createSocialPublicationCommands(variantId: string) {
  const pending = new Map<string, { key: string; id: string }>();

  async function submitOnce(
    action: string,
    key: string,
    work: (id: string) => Promise<{ publication: WorkflowRecord }>,
  ) {
    const previous = pending.get(action);
    const intent = previous?.key === key ? previous : { key, id: crypto.randomUUID() };
    pending.set(action, intent);
    const result = await work(intent.id);
    if (pending.get(action) === intent) pending.delete(action);
    return result.publication;
  }

  return {
    prepare(connectionId: string) {
      return submitOnce("prepare", connectionId, (id) => socialApi.prepare({ id, variantId, connectionId }));
    },
    async apply(action: string, button: HTMLButtonElement, record: WorkflowRecord, acceptSubmission: boolean) {
      const id = record.plan.id;
      switch (action) {
        case "submit":
          if (acceptSubmission) await socialApi.submit(record, record.phase === "failed");
          return;
        case "cancel":
          await socialApi.cancel(record);
          return;
        case "successor":
          return submitOnce(action, id, (successor) => socialApi.successor(record, successor));
        case "article":
          return submitOnce(action, id, (operation) => socialApi.article({ id: operation, draftId: id }));
        default:
          if (action.startsWith("recovery-")) await recoveryAction(action, button, record);
      }
    },
  };
}
