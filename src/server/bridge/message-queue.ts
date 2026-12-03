import { isRecord } from "../../shared/records.js";
import type { RpcRequest } from "../../shared/rpc-types.js";
import { readNativeTurnState } from "./native-turn-state.js";

// Codex pauses its native queue after an interrupted turn. Recover it in the
// bridge so queued messages keep progressing even with no browser connected.
export function createQueueRecovery(request: RpcRequest, onError: (error: unknown) => void = () => {}) {
  const recovering = new Map<string, { again: boolean; promise: Promise<void> | null }>();
  return function recoverQueue(threadId: unknown) {
    if (typeof threadId !== "string" || !threadId) return Promise.resolve();
    const current = recovering.get(threadId);
    if (current) {
      current.again = true;
      return current.promise ?? Promise.resolve();
    }
    const entry: { again: boolean; promise: Promise<void> | null } = { again: false, promise: null };
    recovering.set(threadId, entry);
    const checkQueue = async () => {
      const snapshot = readNativeTurnState(await request("thread/read", { threadId, includeTurns: true }));
      if (!snapshot || snapshot.active) return;
      const queue = await request("thread/queue/list", { threadId, limit: 1 });
      const first = isRecord(queue) && Array.isArray(queue.data) ? queue.data[0] : null;
      if (isRecord(first) && typeof first.id === "string" && first.id)
        await request("thread/queue/start", { threadId, queuedSubmissionId: first.id });
    };
    entry.promise = (async () => {
      do {
        entry.again = false;
        await checkQueue();
      } while (entry.again);
    })()
      .catch(onError)
      .finally(() => recovering.delete(threadId));
    return entry.promise;
  };
}
