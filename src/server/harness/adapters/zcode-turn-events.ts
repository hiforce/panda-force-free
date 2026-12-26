import { HarnessError } from "../../../shared/harness/contracts.js";
import { recordOrEmpty as record, textOrEmpty as text } from "../../../shared/records.js";
import { addTokenCounts, tokenUsage } from "../../../shared/engine/usage.js";
import type { TokenCount } from "../../../shared/engine/types.js";
import type { HarnessAgentEvent } from "../ports.js";

export type ZCodeTurnResult = { stopReason: "complete" | "cancelled"; usage?: TokenCount };
export type ZCodeTurn = {
  inputId: string;
  v4: boolean;
  nativeId?: string;
  emitted: boolean;
  terminalObserved?: boolean;
  result?: ZCodeTurnResult;
  usage?: TokenCount;
  guides: Map<string, { observed: boolean }>;
  emit(event: HarnessAgentEvent): Promise<void>;
  resolve(value: ZCodeTurnResult): void;
  reject(error: unknown): void;
};

export async function receiveZCodeTurnEvent(
  turn: ZCodeTurn,
  params: Record<string, unknown>,
  cancelled: () => boolean,
): Promise<void> {
  const payload = record(params.payload);
  const inputId = text(payload.inputId);
  if (params.type === "turn.steerQueued") {
    const guide = turn.guides.get(inputId);
    if (guide) guide.observed = true;
    return;
  }
  if (params.type === "turn.steerDrained" || params.type === "turn.steerDiscarded") {
    settleQueuedGuides(turn, params.type, payload, cancelled());
    return;
  }
  if (params.type === "turn.started") {
    const guide = turn.guides.get(inputId);
    const nativeId = text(params.turnId);
    if (!nativeId || (guide && cancelled()) || (turn.nativeId && !turn.result)) return;
    if (!guide && (turn.nativeId || inputId !== turn.inputId)) return;
    if (guide) {
      guide.observed = true;
      turn.guides.delete(inputId);
      turn.inputId = inputId;
    }
    turn.nativeId = nativeId;
    turn.result = undefined;
    turn.terminalObserved = false;
    turn.emitted = false;
    await turn.emit({ type: "activity" });
    return;
  }
  if (!turn.nativeId || turn.result || params.turnId !== turn.nativeId || (inputId && inputId !== turn.inputId)) return;
  if (params.type === "model.streaming") {
    if (payload.kind === "reasoning_delta" && text(payload.delta)) await turn.emit({ type: "activity" });
    else if (payload.kind === "text_delta" && typeof payload.delta === "string") {
      turn.emitted = true;
      const messageId = text(payload.messageId);
      await turn.emit({ type: "text", text: payload.delta, ...(messageId ? { messageId } : {}) });
    }
  } else if (params.type === "tool.updated") {
    await toolUpdate(turn, payload);
  } else if (params.type === "turn.completed") {
    turn.terminalObserved = true;
    if (payload.resultType !== "success" && payload.resultType !== "cancelled") {
      turn.reject(new HarnessError("deliveryUncertain", 409));
      return;
    }
    if (!turn.emitted && typeof payload.response === "string" && payload.response)
      await turn.emit({ type: "text", text: payload.response });
    const reported = record(payload.usage);
    const usage =
      reported.source === "provider"
        ? tokenUsage({
            total: {
              ...reported,
              cachedInputTokens: reported.cacheReadTokens,
              cacheWriteInputTokens: reported.cacheWriteTokens,
              reasoningOutputTokens: reported.reasoningTokens,
            },
          })?.total
        : undefined;
    if (usage) turn.usage = addTokenCounts(turn.usage, usage);
    turn.result = { stopReason: payload.resultType === "cancelled" ? "cancelled" : "complete", usage: turn.usage };
    finishZCodeTurn(turn, cancelled());
  } else if (params.type === "turn.failed") turn.reject(new HarnessError("deliveryUncertain", 409));
}

function settleQueuedGuides(turn: ZCodeTurn, type: string, payload: Record<string, unknown>, cancelled: boolean) {
  if ((type === "turn.steerDiscarded" && payload.reason === "promoted") || !Array.isArray(payload.pendingInputIds))
    return;
  // Native queue delivery may create a product turn inside the same runtime turn.
  const pendingIds = new Set(payload.pendingInputIds);
  for (const [commandId, guide] of turn.guides) {
    if (pendingIds.has(`queue_${commandId}`)) {
      guide.observed = true;
      turn.guides.delete(commandId);
    }
  }
  finishZCodeTurn(turn, cancelled);
}

export function finishZCodeTurn(turn: ZCodeTurn, cancelled: boolean) {
  // A guide can become a native follow-up round. Keep receiving its events until it settles.
  if (turn.result && (!turn.guides.size || cancelled || turn.result.stopReason === "cancelled"))
    turn.resolve(cancelled ? { ...turn.result, stopReason: "cancelled" } : turn.result);
}

async function toolUpdate(turn: ZCodeTurn, payload: Record<string, unknown>) {
  if (payload.kind === "batch" && Array.isArray(payload.toolCallIds)) {
    const ids = payload.toolCallIds;
    const status =
      payload.successCount === ids.length ? "complete" : payload.errorCount === ids.length ? "error" : null;
    if (status)
      for (const value of ids) {
        const id = text(value);
        if (id) await turn.emit({ type: "tool", id, name: "tool", status });
      }
    return;
  }
  const id = text(payload.toolCallId);
  if (!id) return;
  const name = text(payload.toolName).slice(0, 120) || "tool";
  if (payload.kind === "scheduled" || payload.kind === "started")
    await turn.emit({ type: "tool", id, name, status: "running" });
  else if (payload.kind === "result" || payload.kind === "error")
    await turn.emit({ type: "tool", id, name, status: payload.kind === "result" ? "complete" : "error" });
}
