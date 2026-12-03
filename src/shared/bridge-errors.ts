export const THREAD_ACTIVE_WRITER = "thread_active_writer";
export const THREAD_NOT_FOUND = "thread_not_found";
export const NO_ACTIVE_TURN = "no_active_turn";
export const INPUT_PREPARATION_TIMEOUT = "input_preparation_timeout";
export const INPUT_PREPARATION_DISCONNECTED = "input_preparation_disconnected";
export const BRIDGE_NOT_DISPATCHED = "bridge_not_dispatched";
export const CLUSTER_DELIVERY_UNCERTAIN = "cluster_delivery_uncertain";

export function nativeConnectionLost(code: string) {
  return code === "codex_disconnected" || code === "codex_response_too_large";
}

export function bridgeErrorMessage(value: unknown, fallback = "Codex request failed") {
  if (value instanceof Error && value.message) return value.message;
  if (typeof value === "string" && value.trim()) return value.trim();
  if (
    value &&
    typeof value === "object" &&
    "message" in value &&
    typeof value.message === "string" &&
    value.message.trim()
  )
    return value.message.trim();
  return fallback;
}

export function bridgeErrorCode(value: unknown) {
  if (value && typeof value === "object" && "code" in value && typeof value.code === "string" && value.code)
    return value.code;
  const message = bridgeErrorMessage(value, "");
  if (/thread-store conflict|already has an active writer/i.test(message)) return THREAD_ACTIVE_WRITER;
  if (/\bno active turn to steer\b/i.test(message)) return NO_ACTIVE_TURN;
  if (/\bthread(?:\s+[0-9a-f-]+)?\s+(?:was\s+)?not found\b/i.test(message)) return THREAD_NOT_FOUND;
  return "codex_error";
}

export function createBridgeError(value: unknown, code = "") {
  return Object.assign(new Error(bridgeErrorMessage(value)), { code: code || bridgeErrorCode(value) });
}

export function rpcErrorPayload(id: unknown, value: unknown) {
  return {
    type: "rpc/error" as const,
    id,
    error: bridgeErrorMessage(value),
    code: bridgeErrorCode(value),
  };
}

export function threadInputErrorMessage(value: unknown) {
  const code = bridgeErrorCode(value);
  if (code === THREAD_ACTIVE_WRITER)
    return "This task is currently running in another Codex app or CLI. Close it there, then try again.";
  if (code === THREAD_NOT_FOUND) return "This task could not be found. Refresh the task list and try again.";
  return bridgeErrorMessage(value);
}
