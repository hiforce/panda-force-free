import type { HarnessConversationSnapshot, HarnessPermission } from "../../shared/harness/contracts.js";
import { harnessPresentation } from "../../shared/harness/presentation.js";
import type { RpcResults } from "../contracts/rpc.js";

import type { runtimeRequest } from "../runtime-access/request.js";
import type { Translate } from "../../shared/i18n/messages.js";
export type HarnessSnapshot = HarnessConversationSnapshot & { permissions: HarnessPermission[] };
export const conversationsPath = "/api/personal/harness/conversations";

export function createdHarnessThread(result: HarnessSnapshot): RpcResults["thread/start"] {
  const thread = harnessPresentation(result);
  const projectId = result.conversation.projectId;
  return {
    thread,
    pandaHarness: true,
    ...(projectId ? { pandaProjectId: projectId, pandaProjectBinding: { threadId: thread.id, projectId } } : {}),
  };
}

/** One revision-ordered cache serves session controls, RPC projections and foreground reads. */
export function createHarnessSnapshotReads(api: ReturnType<typeof runtimeRequest>, t: Translate) {
  const values = new Map<string, HarnessSnapshot>();
  const deleted = new Set<string>();

  function requireActive(id: string) {
    if (deleted.has(id)) throw Object.assign(Error(t("harness.errorNotFound")), { code: "notFound" });
  }

  function remember(result: HarnessSnapshot) {
    const { id, revision } = result.conversation;
    // A successful write can settle after the conversation was archived.
    if (deleted.has(id)) return result;
    const current = values.get(id);
    if (current && current.conversation.revision > revision) return current;
    values.set(id, result);
    return result;
  }

  return {
    get: (id: string) => values.get(id),
    remember,
    forget(id: string) {
      values.delete(id);
      deleted.add(id);
    },
    async read(id: string, cursor?: string, signal?: AbortSignal) {
      signal?.throwIfAborted();
      requireActive(id);
      const result = await api<HarnessSnapshot>(
        `${conversationsPath}/${id}${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ""}`,
        "GET",
        undefined,
        signal,
      );
      signal?.throwIfAborted();
      requireActive(id);
      return cursor ? result : remember(result);
    },
  };
}

export type HarnessSnapshotReads = ReturnType<typeof createHarnessSnapshotReads>;

// History and the interaction observer share a page lifetime. Never reuse
// pagination, independent settings reads, or a request started before a write.
export function foregroundSnapshots(
  source: HarnessSnapshotReads,
  signal: () => AbortSignal,
  now = Date.now,
  wake?: () => void,
) {
  const pending = new Map<string, Promise<HarnessSnapshot>>();
  let report: ((id: string, value: HarnessSnapshot) => void) | undefined;
  const received = new WeakMap<HarnessSnapshot, number>();
  function invalidate(id: string) {
    pending.delete(id);
    const value = source.get(id);
    if (value) received.delete(value);
    wake?.();
  }
  function read(id: string, observe = false) {
    const current = pending.get(id);
    if (current) return current;
    const value = source.get(id);
    const ttl = observe && !value?.conversation.activeRunId ? 30000 : 500;
    if (value && now() - (received.get(value) ?? -Infinity) < ttl) return Promise.resolve(value);
    const work = source
      .read(id, undefined, signal())
      .then((result) => {
        if (pending.get(id) === work) {
          received.set(result, now());
          report?.(id, result);
        }
        return result;
      })
      .finally(() => {
        if (pending.get(id) === work) pending.delete(id);
      });
    pending.set(id, work);
    return work;
  }
  return {
    read,
    invalidate,
    observe(listener: (id: string, value: HarnessSnapshot) => void) {
      report = listener;
    },
  };
}
