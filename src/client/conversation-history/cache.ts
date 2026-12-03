import type { DataView } from "../../shared/data-view.js";
import type { Conversation, EngineTurn, SessionSummary } from "../../shared/engine/types.js";
import { isRecord } from "../../shared/records.js";
import type { PersistentConversationRepository } from "../contracts/repositories.js";
import { reportDiagnostic } from "../../shared/diagnostics.js";
import { canonicalData } from "../../shared/read-model.js";
import { isConversationCacheExpired, threadLastActivityAt } from "./policy.js";

const DATABASE = "panda-force-conversations-v1",
  STORE = "entries",
  SIDEBAR = "__sidebar__";
export { CONVERSATION_CACHE_TTL_MS, isConversationCacheExpired } from "./policy.js";

interface CachedConversation {
  id: string;
  updatedAt: number;
  activityAt?: number;
  thread: Conversation;
}

function readEntry(value: unknown): CachedConversation | null {
  if (!isRecord(value) || typeof value.id !== "string" || value.id === SIDEBAR) return null;
  const { id, thread } = value;
  if (!isRecord(thread) || thread.id !== id || !Array.isArray(thread.turns)) return null;
  return {
    id,
    updatedAt: typeof value.updatedAt === "number" ? value.updatedAt : 0,
    activityAt: typeof value.activityAt === "number" ? value.activityAt : undefined,
    thread: thread as unknown as Conversation,
  };
}

function readSummaries(value: unknown): SessionSummary[] {
  return isRecord(value) && Array.isArray(value.threads)
    ? value.threads.filter((thread): thread is SessionSummary => isRecord(thread) && typeof thread.id === "string")
    : [];
}

function expired(entry: CachedConversation, now: number) {
  return isConversationCacheExpired(entry.thread, { now, cachedAt: entry.activityAt || entry.updatedAt });
}

function compact(thread: DataView<SessionSummary>, maxItems: number): DataView<Conversation> {
  let remaining = maxItems;
  const turns: DataView<EngineTurn>[] = [];
  const source = thread.turns ?? [];
  for (let index = source.length - 1; index >= 0 && remaining > 0; index--) {
    const turn = source[index],
      items = (turn.items || []).slice(-remaining);
    if (items.length || index === source.length - 1) {
      turns.unshift({ ...turn, items });
      remaining -= items.length;
    }
  }
  const first = turns[0],
    oldest = first?.items[0],
    oldestKey = oldest ? `${first.id}:${oldest.id}` : null;
  const truncated = source.reduce((count, turn) => count + (turn.items || []).length, 0) > maxItems;
  return {
    ...thread,
    turns,
    ...(thread.history
      ? {
          history: {
            ...thread.history,
            oldestItemId: oldestKey,
            nextCursor: truncated ? oldestKey : thread.history.nextCursor,
          },
        }
      : {}),
  };
}

// IndexedDB keeps chat text off the synchronous localStorage/render path.
export function createConversationCache({
  identity = null,
  indexedDB,
  maxThreads = 8,
  maxItems = 100,
}: {
  identity?: string | null;
  indexedDB?: IDBFactory;
  maxThreads?: number;
  maxItems?: number;
} = {}): PersistentConversationRepository {
  if (!Number.isSafeInteger(maxThreads) || maxThreads < 0 || !Number.isSafeInteger(maxItems) || maxItems < 0)
    throw new RangeError("Invalid conversation cache capacity");
  const databaseName = typeof identity === "string" && identity ? DATABASE + ":" + identity : null;
  try {
    indexedDB ??= globalThis.indexedDB;
  } catch {}
  const factory = indexedDB;
  let databasePromise: Promise<IDBDatabase | null> | null = null;
  let lastWrite = 0,
    closed = false;
  const removed = new Set<string>();
  let epoch = 0;
  function pruneEntries(store: IDBObjectStore, now: number, set?: (ids: string[]) => void) {
    const request = store.getAll();
    request.onsuccess = () => {
      const entries: CachedConversation[] = [],
        evicted: string[] = [];
      const records: unknown[] = request.result;
      for (const record of records) {
        if (!isRecord(record) || typeof record.id !== "string" || record.id === SIDEBAR) continue;
        const entry = readEntry(record);
        if (!entry || expired(entry, now)) {
          store.delete(record.id);
          evicted.push(record.id);
        } else entries.push(entry);
      }
      entries.sort((a, b) => b.updatedAt - a.updatedAt);
      for (const entry of entries.slice(maxThreads)) {
        store.delete(entry.id);
        evicted.push(entry.id);
      }
      set?.(evicted);
    };
  }
  function database() {
    if (!factory || !databaseName || closed) return Promise.resolve(null);
    if (databasePromise) return databasePromise;
    const pending = new Promise<IDBDatabase | null>((resolve) => {
      let request: IDBOpenDBRequest;
      let abandoned = false;
      try {
        request = factory.open(databaseName, 1);
      } catch (error) {
        reportDiagnostic("conversation-cache.open", error);
        resolve(null);
        return;
      }
      request.onupgradeneeded = () => request.result.createObjectStore(STORE, { keyPath: "id" });
      request.onsuccess = () => {
        if (closed || abandoned) {
          request.result.close();
          resolve(null);
          return;
        }
        request.result.onversionchange = () => {
          request.result.close();
          databasePromise = null;
        };
        resolve(request.result);
      };
      request.onerror = () => {
        reportDiagnostic("conversation-cache.open", request.error);
        resolve(null);
      };
      request.onblocked = () => {
        abandoned = true;
        resolve(null);
      };
    });
    databasePromise = pending;
    void pending.then((db) => {
      if (!db && databasePromise === pending) databasePromise = null;
    });
    return pending;
  }
  async function transaction<T>(
    mode: IDBTransactionMode,
    action: (store: IDBObjectStore, set: (value: T) => void) => void,
  ): Promise<T | null> {
    const generation = epoch;
    try {
      const db = await database();
      if (!db || closed || generation !== epoch) return null;
      return await new Promise<T | null>((resolve) => {
        const tx = db.transaction(STORE, mode),
          store = tx.objectStore(STORE);
        let result: T | null = null;
        action(store, (value) => (result = value));
        tx.oncomplete = () => resolve(!closed && generation === epoch ? result : null);
        tx.onerror = tx.onabort = () => {
          reportDiagnostic("conversation-cache.transaction", tx.error);
          resolve(null);
        };
      });
    } catch (error) {
      reportDiagnostic("conversation-cache.transaction", error);
      return null;
    }
  }
  return {
    close() {
      closed = true;
      epoch++;
      void databasePromise?.then((database) => database?.close());
      databasePromise = null;
    },
    async get(id) {
      if (removed.has(id)) return null;
      return transaction<Conversation | null>("readwrite", (store, set) => {
        const request = store.get(id);
        request.onsuccess = () => {
          const record: unknown = request.result;
          if (id === SIDEBAR || record === undefined) return;
          const entry = readEntry(record);
          if (!entry || expired(entry, Date.now())) store.delete(id);
          else set(entry.thread);
        };
      });
    },
    async put(thread) {
      if (!thread?.id || removed.has(thread.id)) return;
      const value = canonicalData(compact(thread, maxItems));
      const generation = epoch;
      return transaction<boolean>("readwrite", (store, set) => {
        if (generation !== epoch) return;
        const request = store.get(thread.id);
        request.onsuccess = () => {
          const now = Date.now(),
            prior = readEntry(request.result);
          const activityAt = threadLastActivityAt(thread) * 1000 || prior?.activityAt || prior?.updatedAt || now;
          if (
            generation !== epoch ||
            removed.has(thread.id) ||
            isConversationCacheExpired(thread, { now, cachedAt: activityAt })
          )
            store.delete(thread.id);
          else {
            lastWrite = Math.max(now, lastWrite + 1);
            store.put({
              id: thread.id,
              updatedAt: lastWrite,
              activityAt,
              thread: value,
            });
            set(true);
          }
          pruneEntries(store, now);
        };
      });
    },
    async summaries() {
      return transaction<SessionSummary[]>("readonly", (store, set) => {
        const request = store.get(SIDEBAR);
        request.onsuccess = () => set(readSummaries(request.result));
      });
    },
    async saveSummaries(threads) {
      const generation = epoch;
      await transaction("readwrite", (store) => {
        if (generation !== epoch) return;
        store.put({
          id: SIDEBAR,
          threads: threads
            .filter((thread) => !removed.has(thread.id))
            .slice(0, 50)
            .map(({ turns, history, ...summary }) => summary),
        });
      });
    },
    async prune() {
      return (await transaction<string[]>("readwrite", (store, set) => pruneEntries(store, Date.now(), set))) ?? [];
    },
    async remove(id) {
      removed.add(id);
      await transaction("readwrite", (store) => {
        store.delete(id);
        const request = store.get(SIDEBAR);
        request.onsuccess = () => {
          if (request.result)
            store.put({
              ...request.result,
              threads: readSummaries(request.result).filter((thread) => thread.id !== id),
            });
        };
      });
    },
    async clear() {
      epoch++;
      await transaction("readwrite", (store) => store.clear());
    },
  };
}
