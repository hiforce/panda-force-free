import { createBridgeError } from "../../shared/bridge-errors.js";
import { isRecord } from "../../shared/records.js";
import type { Translate } from "../../shared/i18n/messages.js";
import { request } from "../core/http-client.js";
import { decodeJsonResponse } from "../core/http-json.js";
import { errorText } from "../i18n/errors.js";

interface BridgeReply {
  type?: string;
  id?: number;
  error?: unknown;
  code?: string;
  [field: string]: unknown;
}
interface EngineAnswer {
  id: number;
  requestId: string | number;
  result: unknown;
  error: unknown;
}

/** Interpret HTTP envelopes independently of WebSocket and event-stream transport state. */
export function createHttpBridge(translate: Translate, onAuthCheck: () => void) {
  async function postBridge(path: string, payload: unknown, signal?: AbortSignal) {
    const body = JSON.stringify(payload);
    const operation = isRecord(payload) && typeof payload.method === "string" && payload.method ? payload.method : path;
    const connectionError = (cause: unknown) =>
      Object.assign(
        new TypeError(translate("errors.bridgeConnectionInterrupted"), {
          cause,
        }),
        { code: "bridge_network_error", operation },
      );
    let response;
    try {
      response = await request(path, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body,
        cache: "no-store",
        signal,
      });
    } catch (cause) {
      if (signal?.aborted) throw cause;
      throw connectionError(cause);
    }
    let data;
    try {
      data = await decodeJsonResponse<BridgeReply>(response);
    } catch (cause) {
      if (signal?.aborted) throw cause;
      if (!response.ok) data = {};
      else if (cause instanceof TypeError) throw connectionError(cause);
      else
        throw Object.assign(new Error(translate("errors.bridgeInvalidResponse"), { cause }), {
          code: "bridge_invalid_response",
          operation,
          deliveryUncertain: true,
        });
    }
    if (!response.ok) {
      if (response.status === 401) onAuthCheck();
      throw Object.assign(createBridgeError(errorText(data, translate), data?.code), {
        status: response.status,
        operation,
        deliveryUncertain: response.status >= 500,
      });
    }
    return data;
  }
  async function submitEngineAnswer(answer: EngineAnswer) {
    const response = await request("/api/engine/respond", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(answer),
      cache: "no-store",
    });
    const message = await decodeJsonResponse<BridgeReply>(response).catch(() => null);
    if (!response.ok || message?.type !== "ack" || message.id !== answer.id)
      throw createBridgeError(message?.error || translate("errors.couldNotSubmitAnswer"), message?.code);
    return message;
  }
  return { postBridge, submitEngineAnswer };
}
