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
