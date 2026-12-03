import type { NativeItemQuery, NativeTurn } from "../../shared/data-contracts.js";
import type { RpcRequest } from "../../shared/rpc-types.js";
import { nativeItemRecord, nativeTurn, resultPage } from "../protocol/native.js";
import { legacyItemPaginationUnavailable, readLegacyHistory, type HistoryPage } from "./legacy-history.js";
import { readUnindexedHistory } from "./unindexed-history.js";

export const MAX_NATIVE_PAGE_ITEMS = 20;
export type HistorySource = "legacy" | "rollout" | "native";
export interface HistorySourcePage {
  source: HistorySource;
  page: HistoryPage;
  summaries: NativeTurn[];
}

export async function readNativeItemPage(
  request: RpcRequest,
  { threadId, turnId, cursor, limit = 20, maxDurationMs = 2000, now = () => performance.now() }: NativeItemQuery,
): Promise<HistoryPage> {
  const data: HistoryPage["data"] = [];
  let nextCursor = cursor ?? null;
  const seen = new Set<string>(nextCursor ? [nextCursor] : []);
  const started = now();
  for (let i = 0; i < Math.min(limit, MAX_NATIVE_PAGE_ITEMS); i++) {
    // Return the items already available instead of multiplying the native RPC
    // deadline across 20 serial reads. The cursor resumes from the same place.
    if (i > 0 && now() - started >= maxDurationMs) break;
    // A user image item can contain tens of MiB of inline data. Normalize each
    // native item before fetching another instead of receiving a huge batch.
    const response = await request("thread/items/list", {
      threadId,
      ...(turnId ? { turnId } : {}),
      limit: 1,
      sortDirection: "desc",
      ...(nextCursor ? { cursor: nextCursor } : {}),
    });
    const page = resultPage(response, nativeItemRecord);
    data.push(...page.data);
    nextCursor = page.nextCursor;
    if (nextCursor && seen.has(nextCursor)) throw new Error("Native history cursor did not advance");
    if (!nextCursor || !page.data.length) break;
    seen.add(nextCursor);
  }
  return { data, nextCursor };
}

export async function loadHistorySource(
  request: RpcRequest,
  getRollout: (threadId: string) => string | null,
  threadId: string,
  count: number,
  anchor?: { source: HistorySource; cursor: string },
): Promise<HistorySourcePage> {
  const legacy = async (cursor?: string): Promise<HistorySourcePage> => {
    const { summaries, ...page } = await readLegacyHistory(request, threadId, count, cursor);
    return { page, summaries, source: "legacy" };
  };
  const unindexed = async (path: string, cursor?: string): Promise<HistorySourcePage> => ({
    page: await readUnindexedHistory(path, count, cursor),
    summaries: [],
    source: "rollout",
  });
  if (anchor?.source === "legacy") return legacy(anchor.cursor);
  if (anchor?.source === "rollout") {
    const path = getRollout(threadId);
    if (!path) throw new Error("History cursor expired; refresh the conversation");
    return unindexed(path, anchor.cursor);
  }
  const [items, turns] = await Promise.allSettled([
    readNativeItemPage(request, { threadId, limit: count, cursor: anchor?.cursor }),
    request("thread/turns/list", { threadId, limit: 100, sortDirection: "desc", itemsView: "notLoaded" }),
  ]);
  if (items.status === "rejected") {
    if (!anchor && legacyItemPaginationUnavailable(items.reason)) return legacy();
    throw items.reason;
  }
  if (turns.status === "rejected") throw turns.reason;
  const page = items.value;
  const summaries = resultPage(turns.value, nativeTurn).data;
  if (!anchor && !page.data.length && !page.nextCursor && !summaries.length) {
    const path = getRollout(threadId);
    if (path) return unindexed(path);
  }
  return { page, summaries, source: "native" };
}
