import type { EngineEnvelope } from "../../shared/engine/contracts.js";
import { isRecord } from "../../shared/records.js";
import type { RpcRequest } from "../../shared/rpc-types.js";
import { isNativeBridgeTurn, readNativeTurnState, type NativeBridgeTurn } from "./native-turn-state.js";
type ScheduleRecovery = (run: () => void | Promise<void>, delay: number) => () => void;

interface RecoveryRetry {
  turnId: string;
  cancel: (() => void) | null;
  sending: boolean;
}

interface RecoveryState {
  latestTurnId: string | null;
  active: boolean;
  attempts: number;
  retry: RecoveryRetry | null;
  completed: Set<string>;
  automaticTurns: Set<string>;
  ownedTurnId: string | null;
  latestTurn: NativeBridgeTurn | null;
  generation: number;
  recoveryStartedAt: number | null;
}

function isCapacityFailure(turn: NativeBridgeTurn) {
  if (turn.status !== "failed" && turn.status !== "error") return false;
  const error = turn.error || turn.failure;
  const code = isRecord(error) ? (error.codexErrorInfo ?? error.codex_error_info) : null;
  return code === "serverOverloaded" || code === "server_overloaded";
}

function confirmsCapacityFailure(result: unknown, turnId: string) {
  const snapshot = readNativeTurnState(result);
  if (!snapshot || snapshot.active) return false;
  const latest = snapshot.turns.at(-1);
  return latest?.id === turnId && isCapacityFailure(latest);
}

function clearRetry(state: RecoveryState) {
  state.retry?.cancel?.();
  state.retry = null;
}

function recordStartedTurn(state: RecoveryState, turn: NativeBridgeTurn) {
  const automatic = state.automaticTurns.delete(turn.id);
  const awaitingAcknowledgement = state.retry?.sending === true;
  if (state.completed.has(turn.id) || (state.latestTurnId === turn.id && !automatic)) return;
  if (!awaitingAcknowledgement) clearRetry(state);
  if (awaitingAcknowledgement && !automatic) state.ownedTurnId = null;
  else if (!automatic) {
    state.attempts = 0;
    state.recoveryStartedAt = null;
    if (state.ownedTurnId !== turn.id) state.ownedTurnId = null;
  } else state.ownedTurnId = turn.id;
  state.latestTurnId = turn.id;
  state.latestTurn = turn;
  state.active = true;
}

function recordTerminalTurn(state: RecoveryState, turn: NativeBridgeTurn) {
  if (typeof turn.status !== "string" || !["completed", "failed", "interrupted"].includes(turn.status)) return false;
  if (state.completed.has(turn.id)) return false;
  state.completed.add(turn.id);
  if (state.completed.size > 128) {
    const oldest = state.completed.values().next();
    if (!oldest.done) state.completed.delete(oldest.value);
  }
  // An unmatched terminal event can come from history replay.
  if (state.latestTurnId !== turn.id) return false;
  state.latestTurn = turn;
  state.active = false;
  return true;
}

const scheduleTimeout: ScheduleRecovery = (run, delay) => {
  const timer = setTimeout(run, delay);
  return () => clearTimeout(timer);
};

// Recovery follows live terminal events, never errors found in history or a
// nonterminal error notification. Recheck the latest turn before sending input.
export function createAutoContinueRecovery(
  request: RpcRequest,
  onError: (error: unknown) => void = () => {},
  {
    enabled = false,
    schedule = scheduleTimeout,
    now = Date.now,
    random = Math.random,
  }: { enabled?: boolean; schedule?: ScheduleRecovery; now?: () => number; random?: () => number } = {},
) {
  const threads = new Map<string, RecoveryState>();
  let generation = 0,
    nextRecoveryAt = 0;
  const stateFor = (id: string) => {
    let state = threads.get(id);
    if (!state) {
      state = {
        latestTurnId: null,
        active: false,
        attempts: 0,
        retry: null,
        completed: new Set(),
        automaticTurns: new Set(),
        ownedTurnId: null,
        latestTurn: null,
        generation: 0,
        recoveryStartedAt: null,
      };
      threads.set(id, state);
    }
    return state;
  };
  const recover = (threadId: string, state: RecoveryState, turn: NativeBridgeTurn) => {
    if (!enabled || state.ownedTurnId !== turn.id || state.retry || state.attempts >= 3) return;
    state.recoveryStartedAt ??= now();
    const deadline = state.recoveryStartedAt + 300000;
    if (now() >= deadline) return;
    const retry: RecoveryRetry = { turnId: turn.id, cancel: null, sending: false };
    state.retry = retry;
    const run = async () => {
      let deferred = false;
      try {
        if (state.retry !== retry || now() >= deadline) return;
        const result = await request("thread/read", { threadId, includeTurns: true });
        if (state.retry !== retry) return;
        if (
          state.active ||
          state.ownedTurnId !== retry.turnId ||
          now() >= deadline ||
          !confirmsCapacityFailure(result, retry.turnId)
        )
          return;
        // This gate paces only automatic starts; ordinary conversations remain concurrent.
        if (now() < nextRecoveryAt) {
          retry.cancel = schedule(run, nextRecoveryAt - now());
          deferred = true;
          return;
        }
        nextRecoveryAt = now() + 15000;
        retry.sending = true;
        state.attempts++;
        const claim = state.generation;
        const started = await request("turn/start", {
          threadId,
          input: [
            {
              type: "text",
              text: "Continue only unfinished work from the failed turn. Check saved results before repeating file changes or external actions.",
            },
          ],
        });
        const startedId = isRecord(started) && isNativeBridgeTurn(started.turn) ? started.turn.id : undefined;
        if (!startedId || state.generation !== claim || threads.get(threadId) !== state) return;
        state.ownedTurnId = startedId;
        if (!state.completed.has(startedId)) {
          state.automaticTurns.add(startedId);
          state.latestTurnId = startedId;
          state.active = true;
        } else if (state.latestTurnId === startedId && state.latestTurn && isCapacityFailure(state.latestTurn)) {
          if (state.retry === retry) state.retry = null;
          recover(threadId, state, state.latestTurn);
        }
      } catch (error) {
        onError(error);
      } finally {
        if (!deferred && state.retry === retry) state.retry = null;
      }
    };
    retry.cancel = schedule(run, 15000 * 2 ** state.attempts * (1 + random() * 0.25));
  };
  return {
    onNotification(message: EngineEnvelope) {
      if (!enabled) return;
      const { threadId, turn } = message.params || {};
      if (typeof threadId !== "string" || !threadId) return;
      if (message.method === "thread/closed" || message.method === "thread/deleted") {
        const state = threads.get(threadId);
        if (state) clearRetry(state);
        threads.delete(threadId);
        return;
      }
      if (message.method !== "turn/started" && message.method !== "turn/completed") return;
      if (!isNativeBridgeTurn(turn)) return;
      const state = stateFor(threadId);
      if (message.method === "turn/started") {
        recordStartedTurn(state, turn);
        return;
      }
      if (!recordTerminalTurn(state, turn)) return;
      if (turn.status === "completed") {
        clearRetry(state);
        state.attempts = 0;
        state.recoveryStartedAt = null;
        state.automaticTurns.clear();
      } else if (isCapacityFailure(turn)) recover(threadId, state, turn);
    },
    onExplicitInput(threadId: unknown) {
      if (!enabled || typeof threadId !== "string" || !threadId) return;
      const state = stateFor(threadId);
      clearRetry(state);
      state.attempts = 0;
      state.recoveryStartedAt = null;
      state.ownedTurnId = null;
      state.automaticTurns.clear();
      state.generation = ++generation;
      return state.generation;
    },
    onSubmitted(threadId: unknown, turnId: unknown, claim: number | undefined) {
      if (!enabled || typeof threadId !== "string" || typeof turnId !== "string" || !turnId) return;
      const state = threads.get(threadId);
      if (!state || state.generation !== claim) return;
      state.ownedTurnId = turnId;
      // A fast terminal event may arrive before the RPC acknowledgement.
      const latest = state.latestTurn;
      if (state.latestTurnId === turnId && !state.active && latest && isCapacityFailure(latest))
        recover(threadId, state, latest);
    },
    reset() {
      for (const state of threads.values()) clearRetry(state);
      threads.clear();
    },
  };
}
