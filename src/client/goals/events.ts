import type { Goal } from "../../shared/engine/types.js";
import { isRecord } from "../../shared/records.js";

function normalizeGoalStatus(value: unknown) {
  const status = String(value || "active")
    .trim()
    .toLowerCase();
  if (["complete", "completed", "succeeded", "success"].includes(status)) return "completed";
  if (["blocked", "blocking"].includes(status)) return "blocked";
  if (["usage_limited", "usagelimited"].includes(status)) return "usage_limited";
  if (["budget_limited", "budgetlimited"].includes(status)) return "budget_limited";
  if (["paused", "pause"].includes(status)) return "paused";
  if (["failed", "failure", "error", "errored"].includes(status)) return "failed";
  return "active";
}

/** Older engine transports can wrap the goal or deliver a status-only notification. */
export function applyGoalEngineEvent(
  method: string,
  payload: Record<string, unknown>,
  threadId: string,
  existing: Goal | null | undefined,
  timestampSeconds: (value: unknown) => number | null,
): Goal | undefined {
  const source = { ...(isRecord(payload.goal) ? payload.goal : {}), ...payload };
  const goalId = String(source.goalId || source.id || existing?.goalId || "default"),
    updatedAt = (timestampSeconds(source.updatedAt ?? source.timestamp) || 0) * 1000;
  if (existing && existing.goalId !== "default" && existing.goalId !== goalId) return;
  if (existing && updatedAt && existing.updatedAt && updatedAt < existing.updatedAt) return;
  const next: Goal = {
    ...(existing || {}),
    threadId,
    goalId,
    objective: existing?.objective ?? "",
    status: existing?.status || "active",
    updatedAt: updatedAt || existing?.updatedAt || Date.now(),
  };
  if (method === "goal/status/changed" || method === "thread/goal/updated" || source.status !== undefined)
    next.status = normalizeGoalStatus((isRecord(source.status) && source.status.type) || source.status);
  if (source.objective !== undefined) next.objective = String(source.objective || "").trim();
  if (source.detail !== undefined) next.detail = String(source.detail || "").trim();
  if (source.message !== undefined) next.message = String(source.message || "").trim();
  if (isRecord(source.progress)) next.progress = source.progress;
  return next;
}
