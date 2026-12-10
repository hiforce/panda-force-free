import { isRecord } from "../../../shared/records.js";

/** Limit silent turns, not their total execution time. Native progress renews the deadline. */
export const HARNESS_TURN_IDLE_TIMEOUT_MS = 30 * 60 * 1000;

export class HarnessActivityDeadline {
  private timer: ReturnType<typeof setTimeout> | undefined;
  private disposed = false;

  constructor(
    private readonly expire: () => void,
    private readonly idleMs = HARNESS_TURN_IDLE_TIMEOUT_MS,
  ) {
    this.touch();
  }

  touch() {
    if (this.disposed) return;
    if (this.timer !== undefined) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.dispose();
      this.expire();
    }, this.idleMs);
  }

  dispose() {
    this.disposed = true;
    if (this.timer !== undefined) clearTimeout(this.timer);
    this.timer = undefined;
  }
}

export interface HarnessIdleRequestTimeout {
  idleMs: number;
  activity(method: string, params: Record<string, unknown>): boolean;
}

/** ACP control messages and unrelated sessions must not keep a silent turn alive. */
export function acpTurnIdleTimeout(
  sessionId: string,
  idleMs = HARNESS_TURN_IDLE_TIMEOUT_MS,
): HarnessIdleRequestTimeout {
  return {
    idleMs,
    activity(method, params) {
      if (params.sessionId !== sessionId) return false;
      if (method === "session/request_permission") return true;
      if (method !== "session/update" || !isRecord(params.update)) return false;
      const update = params.update;
      if (update.sessionUpdate === "agent_message_chunk" || update.sessionUpdate === "agent_thought_chunk")
        return isRecord(update.content) && typeof update.content.text === "string" && update.content.text.length > 0;
      if (update.sessionUpdate === "tool_call" || update.sessionUpdate === "tool_call_update")
        return typeof update.toolCallId === "string" && update.toolCallId.length > 0;
      return update.sessionUpdate === "plan" && Array.isArray(update.entries) && update.entries.length > 0;
    },
  };
}
