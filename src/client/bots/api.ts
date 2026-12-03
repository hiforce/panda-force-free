import { isRecord } from "../../shared/records.js";
import { requestJson } from "../core/http-json.js";

export async function botRequest<T>(
  path: string,
  method: string,
  signal: AbortSignal,
  body?: unknown,
  timeout = 15000,
) {
  const result = await requestJson<T>("/api/bots" + path, {
    method,
    signal: AbortSignal.any([signal, AbortSignal.timeout(timeout)]),
    body,
    error(_status, payload) {
      const detail = isRecord(payload) && isRecord(payload.error) ? payload.error : {};
      return new Error(typeof detail.code === "string" ? detail.code : "unavailable");
    },
  });
  signal.throwIfAborted();
  return result;
}
