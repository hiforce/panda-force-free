import type { RequestId } from "../../shared/engine/types.js";
import type { MessageId, Translate } from "../../shared/i18n/messages.js";
import { isRecord } from "../../shared/records.js";
import type { StateScope } from "../contracts/ownership.js";
import { requestsFullAccess } from "../../shared/privileged-rpc.js";
import type { RpcResults } from "../contracts/rpc.js";
import { BRIDGE_NOT_DISPATCHED, createBridgeError } from "../../shared/bridge-errors.js";
import { reportDiagnostic } from "../../shared/diagnostics.js";
import { errorCode } from "../../shared/errors.js";
import { createHttpBridge } from "./http-bridge.js";
import { recoverSteeringReceipt } from "./steering-recovery.js";
const WS_CONNECT_TIMEOUT_MS = 2500;
const TRANSPORT_RECONNECT_DELAYS = [1000, 2000, 5000, 10000, 30000];
const RESPOND_TIMEOUT_MS = 15000;
// Allow the server's 30-second native RPC deadline to report its own error,
// while bounding the wait if an acknowledgement is lost in either transport.
const RPC_TIMEOUT_MS = 45000;
// Retry only reads and explicit input preparation. Creation, input, queue
// mutations and approvals may have committed before a connection was lost.
const RETRYABLE_READS = new Set([
  "thread/list",
  "thread/read",
  "thread/goal/get",
  "thread/turns/list",
  "thread/items/list",
  "host/thread/history",
  "host/thread/live",
  "model/list",
  "permissionProfile/list",
]);
interface TransportOptions extends StateScope<"transport"> {
  onMessage(message: unknown): void;
  setStatus(kind: string, text: MessageId): void;
  onAuthCheck(): void;
  onSseDisrupted(): void;
  translate: Translate;
}

function transportSwitchError(code = "") {
  return Object.assign(new Error("Bridge transport changed"), { code, silentTransportSwitch: true });
}

/**
 * Bridge transport: WebSocket with SSE fallback, reconnect backoff, and the
 * rpc()/respondToEngine() request surfaces. Owns the transport fields on the
 * shared state object and hands request delivery to the active transport.
 */
export function createTransport({
  state,
  onMessage,
  setStatus,
  onAuthCheck,
  onSseDisrupted,
  translate,
  mutations,
}: TransportOptions) {
  const { postBridge, submitEngineAnswer } = createHttpBridge(translate, onAuthCheck);
  let transportReconnectTimer: ReturnType<typeof setTimeout> | null = null;
  let transportReconnectAttempt = 0;
  function deliver(message: unknown) {
    try {
      onMessage(message);
    } catch (error) {
      reportDiagnostic("transport.receiver", error);
    }
  }
  function clearWsFallbackTimer() {
    if (state.wsFallbackTimer !== null) clearTimeout(state.wsFallbackTimer);
    mutations.set("wsFallbackTimer", null);
  }
  function clearTransportReconnectTimer() {
    if (transportReconnectTimer !== null) clearTimeout(transportReconnectTimer);
    transportReconnectTimer = null;
  }
  function scheduleTransportReconnect() {
    if (transportReconnectTimer || state.ws || state.events) return;
    const delay =
      TRANSPORT_RECONNECT_DELAYS[Math.min(transportReconnectAttempt++, TRANSPORT_RECONNECT_DELAYS.length - 1)];
    transportReconnectTimer = setTimeout(() => {
      transportReconnectTimer = null;
      if (state.ws || state.events) return;
      mutations.set("transport", "connecting");
      connect();
    }, delay);
  }
  function rejectWebSocketPending() {
    for (const pending of state.pending.values()) pending.reject(transportSwitchError());
    mutations.collection("pending").clear();
  }
  function connectSse() {
    if (state.events) return;
    mutations.set("transport", "sse");
    mutations.set("connected", false);
    setStatus("connecting", "common.connectingToCodex");
    let events;
    try {
      events = new EventSource("/api/events?protocol=engine-v1");
    } catch {
      mutations.set("transport", "connecting");
      scheduleTransportReconnect();
      return;
    }
    mutations.set("events", events);
    events.onopen = () => {
      if (state.events !== events) return;
      transportReconnectAttempt = 0;
      setStatus("connecting", "common.connectingToCodex");
    };
    events.onmessage = (event) => {
      if (state.events !== events) return;
      try {
        const message: unknown = JSON.parse(event.data);
        if (isRecord(message) && message.type === "auth/required") {
          onAuthCheck();
          return;
        }
        deliver(message);
      } catch (error) {
        reportDiagnostic("transport.sse-payload", error);
      }
    };
    events.onerror = () => {
      if (state.events !== events) return;
      onAuthCheck();
      mutations.set("connected", false);
      setStatus("connecting", "common.connectingToCodex");
      onSseDisrupted();
      if (events.readyState === EventSource.CLOSED) {
        events.close();
        mutations.set("events", null);
        mutations.set("transport", "connecting");
        scheduleTransportReconnect();
      }
    };
  }
  function fallbackToSse(ws?: WebSocket | null) {
    if (state.transport === "sse" || (ws && state.ws !== ws)) return;
    clearWsFallbackTimer();
    rejectWebSocketPending();
    mutations.set("connected", false);
    if (ws) {
      ws.onopen = ws.onmessage = ws.onerror = ws.onclose = null;
      try {
        ws.close();
      } catch {}
    }
    mutations.set("ws", null);
    connectSse();
  }
  function connect() {
    if (state.events || state.ws) return;
    const proto = location.protocol === "https:" ? "wss:" : "ws:";
    let ws;
    try {
      ws = new WebSocket(`${proto}//${location.host}/ws`, "panda-engine-v1");
    } catch {
      fallbackToSse();
      return;
    }
    mutations.set("transport", "ws");
    mutations.set("ws", ws);
    const fallback = () => {
      if (state.ws !== ws) return;
      onAuthCheck();
      fallbackToSse(ws);
    };
    mutations.set("wsFallbackTimer", setTimeout(fallback, WS_CONNECT_TIMEOUT_MS));
    ws.onopen = () => {
      if (state.ws === ws) setStatus("connecting", "common.connectingToCodex");
    };
    ws.onmessage = (event) => {
      if (state.ws !== ws) return;
      try {
        const message: unknown = JSON.parse(event.data);
        clearWsFallbackTimer();
        deliver(message);
      } catch (error) {
        reportDiagnostic("transport.ws-payload", error);
        fallback();
      }
    };
    ws.onerror = fallback;
    ws.onclose = fallback;
  }
  const requests = createTransportRequests({
    state,
    mutations,
    postBridge,
    submitEngineAnswer,
    deliver,
    translate,
    fallbackToSse,
  });
  return {
    connect,
    ...requests,
    postBridge,
    clearTransportReconnectTimer,
    resetReconnectBackoff() {
      transportReconnectAttempt = 0;
    },
  };
}

function createTransportRequests({
  state,
  mutations,
  postBridge,
  submitEngineAnswer,
  deliver,
  translate,
  fallbackToSse,
}: Pick<TransportOptions, "state" | "mutations" | "translate"> &
  ReturnType<typeof createHttpBridge> & { fallbackToSse(ws: WebSocket): void; deliver(message: unknown): void }) {
  function rpc<M extends keyof RpcResults>(method: M, params: Record<string, unknown> = {}): Promise<RpcResults[M]> {
    const id = mutations.update("rpcId", (value) => value + 1, true);
    const operationId = crypto.randomUUID();
    const result = dispatchRpc(method, params, id, operationId);
    const reply =
      method === "turn/steer"
        ? result.catch((error) => recoverSteeringReceipt(postBridge, id, operationId, params, error))
        : result;
    return reply as Promise<RpcResults[M]>;
  }
  function dispatchRpc(method: string, params: Record<string, unknown>, id: number, operationId: string) {
    const timeoutError = () =>
      Object.assign(new Error(translate("errors.engineRequestTimedOut", { operation: method })), {
        code: "bridge_timeout",
        operation: method,
      });
    if (
      state.transport === "sse" ||
      requestsFullAccess(params) ||
      (method === "thread/list" && state.ws?.readyState !== WebSocket.OPEN)
    ) {
      const controller = new AbortController(),
        timer = setTimeout(() => controller.abort(), RPC_TIMEOUT_MS);
      const request = async () => {
        const payload = { id, operationId, method, params };
        try {
          return await postBridge("/api/rpc", payload, controller.signal);
        } catch (error) {
          const repeatable =
            RETRYABLE_READS.has(method) || (method === "thread/resume" && params.pandaPrepareInput === true);
          if (errorCode(error) !== "bridge_network_error" || !repeatable || controller.signal.aborted) throw error;
          return postBridge("/api/rpc", payload, controller.signal);
        }
      };
      return request()
        .then((message) => {
          if (message.type !== "rpc/result")
            throw createBridgeError(message.error || translate("errors.bridgeRequestFailed"), message.code);
          if (isRecord(message.projectVisibility))
            deliver({ ...message.projectVisibility, type: "projects/visibility" });
          return message.result;
        })
        .catch((error) => {
          throw controller.signal.aborted ? timeoutError() : error;
        })
        .finally(() => clearTimeout(timer));
    }
    if (state.ws?.readyState === WebSocket.OPEN) {
      const ws = state.ws;
      return new Promise<unknown>((resolve, reject) => {
        const timer = setTimeout(() => {
          mutations.collection("pending").delete(id);
          reject(timeoutError());
          // Reconnect future calls without replaying this one: turn/start,
          // turn/steer and queue additions may already have been accepted.
          fallbackToSse(ws);
        }, RPC_TIMEOUT_MS);
        mutations.collection("pending").set(id, {
          resolve: (value) => {
            clearTimeout(timer);
            resolve(value);
          },
          reject: (error) => {
            clearTimeout(timer);
            reject(error);
          },
        });
        try {
          ws.send(JSON.stringify({ type: "rpc", id, operationId, method, params }));
        } catch {
          fallbackToSse(ws);
        }
      });
    }
    return Promise.reject(transportSwitchError(BRIDGE_NOT_DISPATCHED));
  }
  function respondToEngine(requestId: RequestId, result?: unknown, error?: unknown) {
    const id = mutations.update("rpcId", (value) => value + 1, true);
    if (state.transport === "sse") return submitEngineAnswer({ id, requestId, result, error });
    if (state.ws?.readyState === WebSocket.OPEN) {
      const ws = state.ws;
      return new Promise<unknown>((resolve, reject) => {
        const timer = setTimeout(() => {
          mutations.collection("pending").delete(id);
          reject(new Error(translate("errors.couldNotSubmitAnswer")));
        }, RESPOND_TIMEOUT_MS);
        mutations.collection("pending").set(id, {
          resolve: (value) => {
            clearTimeout(timer);
            resolve(value);
          },
          reject: (failure) => {
            clearTimeout(timer);
            reject(failure);
          },
        });
        try {
          ws.send(
            JSON.stringify(
              error
                ? { type: "engine/error", id, requestId, error }
                : { type: "engine/response", id, requestId, result },
            ),
          );
        } catch (failure) {
          mutations.collection("pending").delete(id);
          clearTimeout(timer);
          fallbackToSse(ws);
          reject(failure);
        }
      });
    }
    return Promise.reject(transportSwitchError());
  }
  return { rpc, respondToEngine };
}
