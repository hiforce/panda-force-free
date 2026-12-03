import { unifiedDiffFromFileChanges } from "../../shared/codex-review.js";
import { isRecord } from "../../shared/records.js";
import { nativeTurn, threadFromResult } from "../protocol/native.js";

export interface ReviewRecorder {
  record(input: { threadId?: unknown; turnId?: unknown; diff?: unknown }): void;
}

export function createThreadReviewRecorder(reviewDiffs: ReviewRecorder) {
  function recordFileChangeDiff({
    threadId,
    turnId,
    changes,
  }: {
    threadId?: unknown;
    turnId?: unknown;
    changes?: unknown;
  }) {
    const diff = unifiedDiffFromFileChanges(Array.isArray(changes) ? changes : []);
    if (diff) reviewDiffs.record({ threadId, turnId, diff });
  }

  function recordReviewDiffsFromRpc(method: string, params: { threadId?: string }, result: unknown) {
    if (!["thread/read", "thread/resume", "thread/turns/list"].includes(method)) return;
    const thread = threadFromResult(result);
    const threadId = thread?.id || params?.threadId;
    const turns =
      thread?.turns ||
      (isRecord(result) && Array.isArray(result.data)
        ? result.data.flatMap((value) => {
            const parsed = nativeTurn(value);
            return parsed ? [parsed] : [];
          })
        : []);
    if (typeof threadId !== "string" || !Array.isArray(turns)) return;
    for (const turn of turns) {
      const changes = (turn?.items || []).flatMap((item) =>
        item?.type === "fileChange" && Array.isArray(item.changes) ? item.changes : [],
      );
      const diff = unifiedDiffFromFileChanges(changes);
      if (typeof turn?.id === "string" && diff) reviewDiffs.record({ threadId, turnId: turn.id, diff });
    }
  }

  return { recordFileChangeDiff, recordReviewDiffsFromRpc };
}
