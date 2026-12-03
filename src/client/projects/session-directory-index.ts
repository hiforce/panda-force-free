import type { DirectoryEntry, DirectorySource } from "../../shared/engine/session-discovery.js";
import { getBrowserI18n } from "../i18n/index.js";

const MAX_DIRECTORY_READS = 3;
const DIRECTORY_READ_TIMEOUT_MS = 15_000;

/** Shared index coalesces sidebar and association reads without owning session state. */
export function createSessionDirectoryIndex(source: DirectorySource, { ttlMs = 60_000 } = {}) {
  let expiresAt = 0,
    generation = 0;
  let value: readonly DirectoryEntry[] = [];
  let pending: { generation: number; promise: Promise<readonly DirectoryEntry[] | null> } | null = null;

  async function readGeneration(requested: number) {
    if (pending?.generation === requested) return pending.promise;
    const signal = AbortSignal.timeout(DIRECTORY_READ_TIMEOUT_MS);
    const promise = (async () => {
      const counts = new Map<string, { count: number; unassignedCount: number }>();
      const seen = new Set<string>();
      let cursor = "";
      do {
        signal.throwIfAborted();
        const result = await source.directories(cursor, signal);
        if (requested !== generation) return null;
        signal.throwIfAborted();
        for (const entry of result.directories) {
          const previous = counts.get(entry.path) || { count: 0, unassignedCount: 0 };
          counts.set(entry.path, {
            count: previous.count + entry.count,
            unassignedCount: previous.unassignedCount + (entry.unassignedCount ?? entry.count),
          });
        }
        cursor = result.nextCursor || "";
        if (cursor && seen.has(cursor)) throw new Error("Repeated session directory cursor");
        seen.add(cursor);
      } while (cursor);
      value = Object.freeze(
        [...counts]
          .map(([path, counts]) => Object.freeze({ path, ...counts }))
          .sort((a, b) => a.path.localeCompare(b.path)),
      );
      expiresAt = Date.now() + ttlMs;
      return value;
    })();
    pending = { generation: requested, promise };
    try {
      return await promise;
    } finally {
      if (pending?.promise === promise) pending = null;
    }
  }

  async function read(): Promise<readonly DirectoryEntry[]> {
    for (let attempt = 0; attempt < MAX_DIRECTORY_READS; attempt++) {
      if (Date.now() < expiresAt) return value;
      const requested = generation;
      const result = await readGeneration(requested);
      if (result && requested === generation) return result;
    }
    const messageId = "sessions.directoryLoadFailed";
    throw Object.assign(new Error(getBrowserI18n().t(messageId)), { messageId });
  }
  return {
    read,
    invalidate() {
      expiresAt = 0;
      generation++;
    },
  };
}
