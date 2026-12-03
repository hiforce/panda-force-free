import type { SearchBuildPhase, SearchBuildProgress } from "../../../shared/search/contracts.js";
import type { SearchJobRow } from "../state.js";

export type ProgressRow = Omit<SearchBuildProgress, "job"> & { requested: number; token: string };
export type BuildUpdate = Pick<SearchBuildProgress, "completed" | "total"> & {
  phase: Exclude<SearchBuildPhase, "queued" | "ready" | "failed">;
};

const stages = { reading: 1, text: 2, knowledge: 3, vector: 4, activating: 5 };
export const searchProgressStageOrder =
  "CASE phase " +
  Object.entries(stages)
    .map(([name, order]) => `WHEN '${name}' THEN ${order}`)
    .join(" ") +
  " ELSE 9 END";

function validCounts(completed: number, total: number | null) {
  return (
    Number.isSafeInteger(completed) &&
    completed >= 0 &&
    (total === null || (Number.isSafeInteger(total) && total >= completed))
  );
}

export function searchProgressUpdate(row: SearchJobRow, value: BuildUpdate, now: () => number) {
  if (!Object.hasOwn(stages, value.phase) || !validCounts(value.completed, value.total)) return;
  return [
    value.phase,
    value.completed,
    value.total,
    now(),
    row.key,
    row.token,
    row.requested,
    stages[value.phase],
    value.phase,
    value.completed,
    row.token,
    row.requested,
    row.revision,
  ] as const;
}

export function canReadSearchProgress(row: SearchJobRow | null): row is SearchJobRow {
  return !!row && row.state !== "disabled" && row.state !== "needsReview";
}

export function viewSearchProgress(row: SearchJobRow, p: ProgressRow | null): SearchBuildProgress | null {
  if (!p || p.requested !== row.requested)
    return row.state === "queued" || row.state === "running"
      ? {
          job: row.key + ":" + row.requested,
          phase: "queued",
          completed: 0,
          total: null,
          startedAt: null,
          updatedAt: row.updatedAt,
          finishedAt: null,
        }
      : null;
  if (
    (!Object.hasOwn(stages, p.phase) && p.phase !== "ready" && p.phase !== "failed") ||
    !validCounts(p.completed, p.total) ||
    !Number.isSafeInteger(p.startedAt) ||
    !Number.isSafeInteger(p.updatedAt) ||
    (p.finishedAt !== null && !Number.isSafeInteger(p.finishedAt))
  )
    return null;
  return {
    job: row.key + ":" + row.requested,
    phase: p.phase,
    completed: p.completed,
    total: p.total,
    startedAt: p.startedAt,
    updatedAt: p.updatedAt,
    finishedAt: p.finishedAt,
  };
}
