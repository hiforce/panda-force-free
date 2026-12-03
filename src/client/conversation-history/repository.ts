import type { DataView } from "../../shared/data-view.js";
import type { Conversation, SessionSummary } from "../../shared/engine/types.js";
import type { ConversationRepository, PersistentConversationRepository } from "../contracts/repositories.js";
import { isConversationCacheExpired } from "./policy.js";

function hasTurns(thread: DataView<SessionSummary>): thread is DataView<Conversation> {
  return Array.isArray(thread.turns);
}

function asConversation(thread: DataView<SessionSummary>): DataView<Conversation> {
  return hasTurns(thread) ? thread : { ...thread, turns: [] };
}

// Memory, persistence revisions and invalidation share one lifecycle. An async
// cache read must never resurrect a deleted conversation or survive logout.
export function createConversationRepository({
  persistent,
  maxThreads = 8,
  cacheReadTimeoutMs = 150,
}: {
  persistent: Omit<PersistentConversationRepository, "close">;
  maxThreads?: number;
  cacheReadTimeoutMs?: number;
}): ConversationRepository {
  if (!Number.isSafeInteger(maxThreads) || maxThreads < 0) throw new RangeError("Invalid conversation memory capacity");
  const memory = new Map<string, DataView<Conversation>>(),
    versions = new Map<string, string>(),
    pendingWrites = new Map<string, string>(),
    removed = new Set<string>();
  let epoch = 0;
  function forget(id: string) {
    memory.delete(id);
    versions.delete(id);
    pendingWrites.delete(id);
  }
  function version(thread: DataView<SessionSummary>) {
    const tail = thread.turns?.at(-1);
    return JSON.stringify([thread.history?.revision, thread.status, tail?.id, tail?.status, tail?.error]);
  }
  function remember(thread: DataView<SessionSummary> | null, { persisted = false } = {}) {
    if (!thread?.id || removed.has(thread.id)) return;
    if (isConversationCacheExpired(thread)) {
      forget(thread.id);
      return;
    }
    memory.delete(thread.id);
    memory.set(thread.id, asConversation(thread));
    if (memory.size > maxThreads) {
      const oldest = memory.keys().next();
      if (!oldest.done) forget(oldest.value);
    }
    const key = version(thread);
    if (persisted) versions.set(thread.id, key);
    else if (thread.history?.revision && versions.get(thread.id) !== key && pendingWrites.get(thread.id) !== key) {
      const generation = epoch;
      pendingWrites.set(thread.id, key);
      void persistent
        .put(thread)
        .then((written) => {
          if (generation === epoch && !removed.has(thread.id) && pendingWrites.get(thread.id) === key) {
            if (written) versions.set(thread.id, key);
            pendingWrites.delete(thread.id);
          }
        })
        .catch(() => {
          if (generation === epoch && pendingWrites.get(thread.id) === key) pendingWrites.delete(thread.id);
        });
    }
  }
  async function load(id: string) {
    if (removed.has(id)) return null;
    const cached = memory.get(id);
    if (cached) {
      if (!isConversationCacheExpired(cached)) return cached;
      forget(id);
    }
    const generation = epoch;
    let timer: ReturnType<typeof setTimeout> | undefined;
    // Persistence is optional: a blocked IndexedDB transaction must not hold
    // session navigation ahead of the authoritative server history request.
    const thread = await Promise.race([
      Promise.resolve()
        .then(() => persistent.get(id))
        .catch(() => null),
      new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), cacheReadTimeoutMs);
      }),
    ]).finally(() => clearTimeout(timer));
    if (generation !== epoch || removed.has(id)) return null;
    // Prefer live data written while the persistent read was in flight.
    const live = memory.get(id);
    if (live) return live;
    if (thread) remember(thread, { persisted: true });
    return memory.get(id) || null;
  }
  async function prune() {
    for (const [id, thread] of memory) if (isConversationCacheExpired(thread)) forget(id);
    const generation = epoch,
      snapshot = new Map(memory),
      ids = await persistent.prune();
    if (generation !== epoch) return;
    for (const id of ids || []) if (memory.get(id) === snapshot.get(id)) forget(id);
  }
  return {
    remember,
    load,
    forget,
    prune,
    has: (id) => id !== undefined && memory.has(id),
    get: (id) => memory.get(id) ?? null,
    async remove(id) {
      removed.add(id);
      forget(id);
      await persistent.remove(id);
    },
    async clear() {
      epoch++;
      memory.clear();
      versions.clear();
      pendingWrites.clear();
      await persistent.clear();
    },
    async summaries() {
      const generation = epoch,
        rows = await persistent.summaries();
      return generation === epoch ? rows : [];
    },
    saveSummaries: (rows) => persistent.saveSummaries(rows),
  };
}
