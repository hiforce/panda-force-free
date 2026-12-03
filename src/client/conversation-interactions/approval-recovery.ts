import type { RequestId } from "../../shared/engine/types.js";
import { isRecord } from "../../shared/records.js";
import { requestJson } from "../core/http-json.js";

interface PendingRequest {
  id: RequestId;
  method: string;
}

interface ApprovalRecoveryOptions {
  pending: ReadonlyMap<RequestId, unknown>;
  receive(request: PendingRequest): Promise<void>;
  remove(id: RequestId): void;
}

function isPendingRequest(value: unknown): value is PendingRequest {
  return (
    isRecord(value) &&
    (typeof value.id === "string" || (typeof value.id === "number" && Number.isFinite(value.id))) &&
    typeof value.method === "string"
  );
}

interface Refresh {
  controller: AbortController;
  changed: Set<RequestId>;
  work: Promise<void>;
}

/** Reconcile only the requests untouched since the snapshot began. */
export function createApprovalRecovery({ pending, receive, remove }: ApprovalRecoveryOptions) {
  let active: Refresh | null = null;

  async function reconcile(controller: AbortController, before: readonly RequestId[], changed: Set<RequestId>) {
    const { signal } = controller;
    try {
      const result = await requestJson<unknown>("/api/approvals", { cache: "no-store", timeoutMs: 10000, signal });
      if (
        signal.aborted ||
        !isRecord(result) ||
        !Array.isArray(result.requests) ||
        !result.requests.every(isPendingRequest)
      )
        return;
      const ids = new Set(result.requests.map(({ id }) => id));
      for (const id of before) {
        if (signal.aborted) return;
        if (!ids.has(id) && !changed.has(id)) remove(id);
      }
      for (const request of result.requests) {
        if (signal.aborted) return;
        if (!changed.has(request.id)) await receive(request);
      }
    } catch {
      /* Live events still update the inbox when its snapshot cannot be read. */
    }
  }

  return {
    refresh() {
      if (active) return active.work;
      const controller = new AbortController();
      const before = [...pending.keys()];
      const changed = new Set<RequestId>();
      const work = Promise.resolve()
        .then(() => reconcile(controller, before, changed))
        .finally(() => {
          if (active?.controller === controller) active = null;
        });
      active = { controller, changed, work };
      return work;
    },
    observe(id: RequestId) {
      active?.changed.add(id);
    },
    cancel() {
      const refresh = active;
      active = null;
      refresh?.controller.abort();
    },
  };
}
