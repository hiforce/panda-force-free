import { errorMessage } from "../../shared/errors.js";
import type { RpcRequest } from "../../shared/rpc-types.js";
import { nativeTurn, resultPage, type NativeItem } from "../protocol/native.js";

export type HistoryPage = {
  data: { turnId: string; item: NativeItem; startedAtMs: number | null }[];
  nextCursor: string | null;
};

export function legacyItemPaginationUnavailable(error: unknown) {
  return /^thread\/items\/list is not supported yet[.!]?$/i.test(errorMessage(error));
}

// Legacy Codex stores messages by turn. Fetch the conversational items from
// one turn at a time to avoid sending an entire tool-heavy rollout over IPC.
export async function readLegacyHistory(request: RpcRequest, threadId: string, limit: number, cursor?: string) {
  const [turnCursor, consumed] = cursor ? (JSON.parse(cursor) as [string | null, number]) : [null, 0];
  if (
    (turnCursor !== null && typeof turnCursor !== "string") ||
    !Number.isSafeInteger(consumed) ||
    consumed < 0 ||
    consumed > 20
  )
    throw new Error("History cursor expired; refresh the conversation");
  const data: HistoryPage["data"] = [];
  const summaries: NonNullable<ReturnType<typeof nativeTurn>>[] = [];
  let nextCursor = turnCursor;
  let skip = consumed;
  const start = performance.now();
  for (let step = 0; step < limit && (step === 0 || performance.now() - start < 2000); step++) {
    const page = resultPage(
      await request("thread/turns/list", {
        threadId,
        limit: 1,
        sortDirection: "desc",
        itemsView: "summary",
        ...(nextCursor ? { cursor: nextCursor } : {}),
      }),
      nativeTurn,
    );
    const turn = page.data[0];
    if (!turn) {
      nextCursor = null;
      break;
    }
    const { items, ...summary } = turn;
    summaries.push({ ...summary, items: [] });
    const newest = [...items].reverse();
    const visible = newest.slice(skip, skip + limit - data.length);
    for (const item of visible) data.push({ turnId: turn.id, item, startedAtMs: null });
    skip += visible.length;
    if (skip < newest.length) return { data, nextCursor: JSON.stringify([nextCursor, skip]), summaries };
    if (page.nextCursor && page.nextCursor === nextCursor) throw new Error("Native history cursor did not advance");
    nextCursor = page.nextCursor;
    skip = 0;
    if (data.length >= limit || !nextCursor) break;
  }
  return { data, nextCursor: nextCursor ? JSON.stringify([nextCursor, 0]) : null, summaries };
}
