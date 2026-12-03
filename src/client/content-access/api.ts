import { isRecord } from "../../shared/records.js";
import { requestJson } from "../core/http-json.js";
import type { ContentAccessView } from "../../shared/content-access.js";
export async function contentAccessRequest<T>(
  path = "",
  method = "GET",
  body?: unknown,
  signal?: AbortSignal,
): Promise<T> {
  return requestJson("/api/content-access" + path, {
    method,
    signal,
    body,
    error: (_, result) => new Error(isRecord(result) && typeof result.code === "string" ? result.code : "unavailable"),
  });
}
export const readContentAccess = (signal?: AbortSignal) =>
  contentAccessRequest<ContentAccessView>("", "GET", undefined, signal);
