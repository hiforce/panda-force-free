import type { ContentPart } from "../../shared/engine/types.js";
import type {
  RolloutEvent,
  RolloutItem,
  RolloutPayload,
  RolloutQuestion,
  RolloutState,
  RolloutTurn,
} from "./rollout-types.js";
import { createHash } from "node:crypto";
import { visibleHarnessText } from "../../shared/harness/text.js";
import { isRecord } from "../../shared/records.js";
import {
  commandFromToolInput,
  contentChangeDiff,
  contentText,
  messageItem,
  outputDetails,
  reasoningItem,
} from "./rollout-items.js";
import { readRolloutEvent } from "./rollout-protocol.js";
import { rolloutTokenUsage } from "./rollout-usage.js";
import { latestTokenUsage } from "../../shared/engine/usage.js";
export function newState(): RolloutState {
  return {
    active: false,
    turn: null,
    itemIndex: new Map(),
    commandCalls: new Map(),
    activeCommandId: null,
    userSequence: 0,
    eventSequence: 0,
    lastUserRecord: null,
    patchSequence: 0,
    questionTurns: new Map(),
    lastEventAt: null,
    tokenUsage: undefined,
  };
}

function identifiedItem(item: RolloutQuestion): item is RolloutItem {
  return typeof item.id === "string" && item.id.length > 0;
}

function upsertItem(state: RolloutState, item: RolloutQuestion) {
  if (!state.turn || !identifiedItem(item)) return;
  const index = state.itemIndex.get(item.id);
  if (index === undefined) {
    state.itemIndex.set(item.id, state.turn.items.length);
    state.turn.items.push(item);
  } else state.turn.items[index] = { ...state.turn.items[index], ...item };
}

function finishActiveCommand(state: RolloutState, raw: unknown) {
  if (!state.turn || !state.activeCommandId) return;
  const index = state.itemIndex.get(state.activeCommandId);
  if (index === undefined) return;
  const current = state.turn.items[index];
  const details = outputDetails(raw);
  state.turn.items[index] = {
    ...current,
    status: details.running ? "inProgress" : details.failed ? "failed" : "completed",
    aggregatedOutput: details.output || current.aggregatedOutput || "",
    ...(details.exitCode === null ? {} : { exitCode: details.exitCode }),
  };
  if (!details.running) state.activeCommandId = null;
}

function startRolloutTurn(state: RolloutState, id: string, startedAt?: number) {
  state.active = true;
  state.itemIndex.clear();
  state.commandCalls.clear();
  state.activeCommandId = null;
  state.userSequence = 0;
  state.lastUserRecord = null;
  state.patchSequence = 0;
  state.turn = {
    id,
    status: "inProgress",
    itemsView: "full",
    items: [],
    ...(startedAt === undefined ? {} : { startedAt }),
  };
}

function settleRolloutTurn(state: RolloutState, turn: RolloutTurn, payload: RolloutPayload) {
  state.active = false;
  turn.status = payload.type === "turn_aborted" ? "interrupted" : "completed";
  const questions = state.questionTurns.get(turn.id);
  if (questions) questions.status = turn.status;
  if (payload.completed_at !== undefined) turn.completedAt = payload.completed_at;
  for (const item of turn.items) if (item.status === "inProgress") item.status = turn.status;
  state.activeCommandId = null;
}

export function applyRolloutEvent(state: RolloutState, input: unknown) {
  if (!isRecord(input)) return state;
  // Metadata records still separate distinct inputs in the native journal.
  state.eventSequence += 1;
  if (typeof input.timestamp === "string") state.lastEventAt = input.timestamp;
  const event = readRolloutEvent(input);
  if (!event) return state;
  const payload = event.payload;
  if (event.type === "event_msg" && payload.type === "token_count") {
    state.tokenUsage = latestTokenUsage(state.tokenUsage, rolloutTokenUsage(payload.info, event.timestamp));
    return state;
  }
  if (event.type === "event_msg" && payload.type === "task_started" && payload.turn_id) {
    startRolloutTurn(state, payload.turn_id, payload.started_at);
    return state;
  }
  const turn = state.turn;
  if (!turn) return state;
  if (
    event.type === "event_msg" &&
    ["task_complete", "turn_aborted"].includes(payload.type) &&
    (!payload.turn_id || payload.turn_id === turn.id)
  ) {
    settleRolloutTurn(state, turn, payload);
    return state;
  }
  const legacyUser = event.type === "event_msg" && payload.type === "user_message";
  const nativeUser = event.type === "response_item" && payload.type === "message" && payload.role === "user";
  if (legacyUser || nativeUser) return applyUserRecord(state, turn, event, payload);
  if (event.type === "event_msg" && payload.type === "patch_apply_end") {
    if (payload.turn_id && payload.turn_id !== turn.id) return state;
    const changes = Object.entries(payload.changes || {}).map(([path, change]) => ({
      path,
      kind: { type: change?.type || "update", move_path: change?.move_path || null },
      diff: change?.unified_diff || contentChangeDiff(change),
    }));
    if (changes.length) {
      state.patchSequence += 1;
      upsertItem(state, {
        id: `host-patch-${turn.id}-${state.patchSequence}`,
        type: "fileChange",
        status: payload.success === false ? "failed" : payload.status || "completed",
        changes,
        aggregatedOutput: payload.stderr || payload.stdout || "",
      });
    }
    return state;
  }
  return event.type === "response_item" ? applyResponseItem(state, turn, payload) : state;
}

function applyResponseItem(state: RolloutState, turn: RolloutTurn, payload: RolloutPayload) {
  const message = messageItem(payload);
  if (message) {
    upsertItem(state, message);
    return state;
  }
  const reasoning = reasoningItem(payload);
  if (reasoning) {
    upsertItem(state, reasoning);
    return state;
  }
  // Host rollouts use function calls for questionnaires, even when native thread reads omit them.
  if (payload.type === "function_call" && /(?:^|[./_])request_user_input(?:_async)?$/.test(payload.name || ""))
    return applyQuestionRecord(state, turn, payload);
  if (payload.type === "custom_tool_call") {
    const command = commandFromToolInput(payload.input);
    if (!command) return state;
    const id = payload.id || payload.call_id;
    state.activeCommandId = id || null;
    if (id) {
      upsertItem(state, { id, type: "commandExecution", command, status: "inProgress", aggregatedOutput: "" });
      if (payload.call_id) state.commandCalls.set(payload.call_id, id);
    }
    return state;
  }
  if (payload.type === "custom_tool_call_output") {
    const commandId = payload.call_id ? state.commandCalls.get(payload.call_id) : undefined;
    if (commandId) state.activeCommandId = commandId;
    finishActiveCommand(state, payload.output);
    return state;
  }
  if (payload.type === "function_call_output") finishActiveCommand(state, payload.output);
  return state;
}

function applyUserRecord(state: RolloutState, turn: RolloutTurn, event: RolloutEvent, payload: RolloutPayload) {
  const legacyUser = event.type === "event_msg" && payload.type === "user_message";
  const nativeUser = event.type === "response_item" && payload.type === "message" && payload.role === "user";
  const text = legacyUser ? String(payload.message || "").trim() : contentText(payload.content).trim();
  const nativeImages =
    nativeUser && Array.isArray(payload.content)
      ? payload.content.filter((part) => isRecord(part) && ["input_image", "image"].includes(String(part.type)))
      : [];
  const content: ContentPart[] = [
    ...(text ? [{ type: "text", text }] : []),
    ...(payload.local_images || []).map((path) => ({ type: "localImage", path })),
    ...(payload.images || []).map((url) => ({ type: "image", url })),
  ];
  if (!content.length && !nativeImages.length) return state;
  // Codex stores the same input as separate parts and as one concatenated event.
  const key = createHash("sha256")
    .update(visibleHarnessText(text))
    .update("\0" + (nativeImages.length + (payload.images?.length || 0) + (payload.local_images?.length || 0)))
    .digest("hex");
  const timestamp = Date.parse(event.timestamp || ""),
    previous = state.lastUserRecord;
  if (
    previous &&
    previous.source !== event.type &&
    previous.key === key &&
    (previous.sequence === state.eventSequence - 1 ||
      (Number.isFinite(timestamp) && Math.abs(timestamp - previous.timestamp) <= 250))
  ) {
    state.lastUserRecord = null;
    return state;
  }
  state.lastUserRecord = { source: event.type, key, sequence: state.eventSequence, timestamp };
  state.userSequence += 1;
  for (const questions of state.questionTurns.values())
    for (const item of questions.items) {
      if (item.questionState === "earlier") continue;
      item.questionState = "earlier";
      if (questions.id === turn.id) upsertItem(state, item);
    }
  if (legacyUser && state.userSequence > 1 && content.length) {
    upsertItem(state, {
      id: `host-user-${turn.id}-${state.userSequence}`,
      type: "userMessage",
      ...(payload.client_id ? { clientId: payload.client_id } : {}),
      steer: true,
      content,
      status: "completed",
    });
  }
  return state;
}

function applyQuestionRecord(state: RolloutState, turn: RolloutTurn, payload: RolloutPayload) {
  const item: RolloutQuestion = {
    // Native history uses the tool call ID. Older records without an ID are history-only.
    id: payload.call_id || payload.id,
    ...(payload.call_id ? { callId: payload.call_id } : {}),
    ...(payload.id ? { questionSourceId: payload.id } : {}),
    type: "dynamicToolCall",
    tool: payload.name,
    arguments: payload.arguments,
    status: "completed",
    ...(state.userSequence > 0 ? { questionUserSequence: state.userSequence } : {}),
  };
  const previousQuestion = state.questionTurns.get(turn.id)?.items.find((previous) => previous.id === item.id);
  if (previousQuestion?.questionState) item.questionState = previousQuestion.questionState;
  upsertItem(state, item);
  const questions = state.questionTurns.get(turn.id) || {
    id: turn.id,
    status: turn.status,
    items: [],
  };
  if (!questions.items.some((existing) => existing.id === item.id)) questions.items.push(item);
  questions.items = questions.items.slice(-30);
  state.questionTurns.set(turn.id, questions);
  while (state.questionTurns.size > 32) state.questionTurns.delete(state.questionTurns.keys().next().value!);
  return state;
}
