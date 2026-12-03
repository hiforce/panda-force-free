import { reportDiagnostic } from "../../shared/diagnostics.js";
import { isRecord } from "../../shared/records.js";

interface GoalSnapshotReader {
  rpc(method: "thread/goal/get", params: { threadId: string }): Promise<unknown>;
  apply(method: "thread/goal/updated", payload: { threadId: string; goal: Record<string, unknown> }): void;
  clear(threadId: string): void;
}

interface SnapshotRequest {
  stale: boolean;
  promise: Promise<void>;
}

/** A snapshot cannot overwrite a notification received while its read was in flight. */
export function createGoalLoader({ rpc, apply, clear }: GoalSnapshotReader) {
  const requests = new Map<string, SnapshotRequest>();
  return {
    changed(threadId: string) {
      const request = requests.get(threadId);
      if (request) request.stale = true;
    },
    load(threadId: string) {
      if (!threadId) return Promise.resolve();
      const existing = requests.get(threadId);
      if (existing) return existing.promise;
      const request: SnapshotRequest = { stale: false, promise: Promise.resolve() };
      request.promise = Promise.resolve().then(async () => {
        try {
          const result = await rpc("thread/goal/get", { threadId });
          if (request.stale || !isRecord(result)) return;
          const { goal } = result;
          if (goal === null) clear(threadId);
          else if (
            isRecord(goal) &&
            typeof goal.objective === "string" &&
            typeof goal.status === "string" &&
            (!goal.threadId || goal.threadId === threadId)
          )
            apply("thread/goal/updated", { threadId, goal });
        } catch (error) {
          reportDiagnostic("goal-snapshot", error);
        } finally {
          if (requests.get(threadId) === request) requests.delete(threadId);
        }
      });
      requests.set(threadId, request);
      return request.promise;
    },
  };
}
