import { createHash, randomBytes } from "node:crypto";
import type { HistoryQuery, NativeTurn } from "../../shared/data-contracts.js";
import { isRecord } from "../../shared/records.js";
import type { RpcRequest } from "../../shared/rpc-types.js";
import { createEvictionLogger } from "../misc/eviction-log.js";
import {
  loadHistorySource,
  MAX_NATIVE_PAGE_ITEMS,
  type HistorySource,
  type HistorySourcePage,
} from "./history-pages.js";

export { readNativeItemPage } from "./history-pages.js";
const logEviction = createEvictionLogger("paged-history");

interface HistoryAnchor {
  generation: string;
  cursor: string;
  source: HistorySource;
  before: number;
}

interface HistoryThreadState {
  generation: string;
  orders: Map<string, number>;
  turnOrders: Map<string, number>;
  maxOrder: number;
  seen: number;
  latest: Map<string, number>;
  source?: HistorySource;
  page: { key: string; value: HistorySourcePage; expiresAt: number } | null;
  pending: { key: string; work: Promise<HistorySourcePage> } | null;
}

interface PagedHistoryOptions<TThread> {
  request: RpcRequest;
  getThread(threadId: string): Promise<TThread>;
  getRollout?(threadId: string): string | null;
  fingerprint?(threadId: string): string | null;
}

function decodeAnchor(cursor: unknown, threadId: string, epoch: string, stored: HistoryThreadState): HistoryAnchor {
  try {
    if (typeof cursor !== "string" || cursor.length > 16384) throw new Error();
    const value: unknown = JSON.parse(Buffer.from(cursor, "base64url").toString());
    if (
      !isRecord(value) ||
      value.epoch !== epoch ||
      value.generation !== stored.generation ||
      value.threadId !== threadId ||
      value.source !== stored.source ||
      !stored.source ||
      typeof value.cursor !== "string" ||
      typeof value.before !== "number" ||
      !Number.isSafeInteger(value.before)
    )
      throw new Error();
    return { generation: stored.generation, cursor: value.cursor, source: stored.source, before: value.before };
  } catch {
    throw new Error("History cursor expired; refresh the conversation");
  }
}

type OrderedNativeTurn = Omit<NativeTurn, "items"> & {
  historyOrder: number;
  itemsView: "full";
  items: Array<NativeTurn["items"][number] & { historyOrder: number }>;
};

function nativeRecordKey(record: HistorySourcePage["page"]["data"][number]) {
  return `${record.turnId}:${record.item.id}`;
}

function projectHistoryWindow(
  stored: HistoryThreadState,
  { page, summaries, source }: HistorySourcePage,
  {
    thread,
    threadId,
    epoch,
    anchor,
    revision,
    oldestItemId,
  }: {
    thread: unknown;
    threadId: string;
    epoch: string;
    anchor: HistoryAnchor | null;
    revision?: string;
    oldestItemId?: string;
  },
) {
  if (!anchor && stored.source !== source) {
    if (stored.source) stored.generation = randomBytes(6).toString("hex");
    stored.orders.clear();
    stored.turnOrders.clear();
    stored.latest.clear();
    stored.maxOrder = -1;
    stored.seen = 0;
    stored.source = source;
  }
  const revisionPrefix = `${epoch}:${stored.generation}:${source}:`;
  const records = [...page.data].reverse(),
    knownIndex = records.findIndex((record) => stored.orders.has(nativeRecordKey(record)));
  let order = anchor
    ? anchor.before - records.length
    : knownIndex >= 0
      ? stored.orders.get(nativeRecordKey(records[knownIndex]!))! - knownIndex
      : stored.maxOrder + 1;
  const turns = new Map<string, OrderedNativeTurn>(),
    metadata = new Map(summaries.map((turn) => [turn.id, turn])),
    latest = new Map<string, number>();
  for (const record of records) {
    const key = nativeRecordKey(record);
    if (stored.orders.has(key)) order = stored.orders.get(key)!;
    else {
      stored.orders.set(key, order);
      stored.seen++;
    }
    stored.maxOrder = Math.max(stored.maxOrder, order);
    stored.turnOrders.set(record.turnId, Math.min(stored.turnOrders.get(record.turnId) ?? order, order));
    let turn = turns.get(record.turnId);
    if (!turn) {
      const info = metadata.get(record.turnId) || {
        id: record.turnId,
        status: "completed",
        startedAt: record.startedAtMs == null ? null : record.startedAtMs / 1000,
      };
      turn = { ...info, itemsView: "full", historyOrder: stored.turnOrders.get(record.turnId)!, items: [] };
      turns.set(record.turnId, turn);
    }
    turn.items.push({ ...record.item, historyOrder: order });
    latest.set(key, order);
    order++;
  }
  const refresh = !anchor && typeof revision === "string" && revision.startsWith(revisionPrefix);
  const minOrder = records.length ? stored.orders.get(nativeRecordKey(records[0]!))! : Infinity;
  const removedItemIds = refresh
    ? [...stored.latest].filter(([key, rank]) => rank >= minOrder && !latest.has(key)).map(([key]) => key)
    : [];
  // The newest turn may be running before it has any visible persisted items.
  const newest = summaries[0];
  if (!anchor && newest && !turns.has(newest.id)) {
    const historyOrder = stored.turnOrders.get(newest.id) ?? stored.maxOrder + 1;
    stored.turnOrders.set(newest.id, historyOrder);
    turns.set(newest.id, { ...newest, historyOrder, itemsView: "full", items: [] });
  }
  const resultTurns = [...turns.values()].sort((a, b) => a.historyOrder - b.historyOrder);
  const nextRevision =
    revisionPrefix +
    createHash("sha256")
      .update(JSON.stringify([thread, resultTurns]))
      .digest("hex");
  const nextCursor = page.nextCursor
    ? Buffer.from(
        JSON.stringify({
          epoch,
          generation: stored.generation,
          threadId,
          source,
          cursor: page.nextCursor,
          before: Number.isFinite(minOrder) ? minOrder : (anchor?.before ?? stored.maxOrder + 1),
        }),
      ).toString("base64url")
    : null;
  if (!anchor) stored.latest = latest;
  while (stored.orders.size > 4000) stored.orders.delete(stored.orders.keys().next().value!);
  while (stored.turnOrders.size > 4000) stored.turnOrders.delete(stored.turnOrders.keys().next().value!);
  return {
    nativePages: true,
    mode: anchor ? "page" : refresh ? "delta" : "snapshot",
    revision: nextRevision,
    preserveOlderPages: refresh,
    resetLoadedHistory: !anchor && Boolean(revision) && !refresh,
    removedItemIds,
    turns: refresh && revision === nextRevision ? [] : resultTurns,
    nextCursor,
    oldestItemId:
      refresh && oldestItemId ? oldestItemId : records.length ? `${records[0].turnId}:${records[0].item.id}` : null,
    totalItems: Math.max(stored.seen, records.length + (page.nextCursor ? 1 : 0)),
  };
}

// Adapt native and compatibility pages to the same browser history contract.
export function createPagedConversationHistory<TThread>({
  request,
  getThread,
  getRollout = () => null,
  fingerprint = () => null,
}: PagedHistoryOptions<TThread>) {
  const epoch = randomBytes(8).toString("hex"),
    threads = new Map<string, HistoryThreadState>();
  async function readPage(threadId: string, stored: HistoryThreadState, limit: number, anchor: HistoryAnchor | null) {
    const count = Math.min(limit, MAX_NATIVE_PAGE_ITEMS);
    const load = () => loadHistorySource(request, getRollout, threadId, count, anchor ?? undefined);
    // Older pages are explicit reads. Only the latest window participates in
    // background polling and needs a bounded cache and in-flight coalescing.
    if (anchor) return load();
    const mark = fingerprint(threadId),
      key = JSON.stringify([mark, Math.min(limit, MAX_NATIVE_PAGE_ITEMS)]);
    if (mark !== null && stored.page?.key === key && Date.now() < stored.page.expiresAt) return stored.page.value;
    if (stored.pending?.key === key) return stored.pending.work;
    const pending = { key, work: load() };
    stored.pending = pending;
    try {
      const value = await pending.work;
      if (
        mark !== null &&
        stored.pending === pending &&
        threads.get(threadId) === stored &&
        fingerprint(threadId) === mark
      )
        stored.page = { key, value, expiresAt: value.source === "rollout" ? Date.now() + 5000 : Infinity };
      return value;
    } finally {
      if (stored.pending === pending) stored.pending = null;
    }
  }
  return {
    invalidate(threadId: string) {
      const stored = threads.get(threadId);
      if (stored) {
        stored.page = null;
        stored.pending = null;
      }
    },
    async read({ threadId, cursor, revision, oldestItemId, limit = 100 }: HistoryQuery = {}) {
      if (typeof threadId !== "string" || !threadId) throw new Error("Invalid thread id");
      if (!Number.isInteger(limit) || limit < 1 || limit > 100)
        throw new Error("History limit must be between 1 and 100");
      let stored = threads.get(threadId);
      if (!stored)
        stored = {
          generation: randomBytes(6).toString("hex"),
          orders: new Map(),
          turnOrders: new Map(),
          maxOrder: -1,
          seen: 0,
          latest: new Map(),
          page: null,
          pending: null,
        };
      const anchor = cursor ? decodeAnchor(cursor, threadId, epoch, stored) : null;
      threads.delete(threadId);
      threads.set(threadId, stored);
      while (threads.size > 8) {
        threads.delete(threads.keys().next().value!);
        logEviction("thread page state");
      }
      const generation = stored.generation;
      const [thread, { page, summaries, source }] = await Promise.all([
        getThread(threadId),
        readPage(threadId, stored, limit, anchor),
      ]);
      if (
        (anchor &&
          (threads.get(threadId) !== stored ||
            anchor.generation !== stored.generation ||
            anchor.source !== stored.source)) ||
        (!anchor && generation !== stored.generation && source !== stored.source)
      )
        throw new Error("History cursor expired; refresh the conversation");
      return {
        thread,
        history: projectHistoryWindow(
          stored,
          { page, summaries, source },
          { thread, threadId, epoch, anchor, revision, oldestItemId },
        ),
      };
    },
    clear() {
      threads.clear();
    },
  };
}
