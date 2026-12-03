import { HttpJsonError, requestJson } from "../core/http-json.js";
import { isRecord } from "../../shared/records.js";
export class DatabaseRequestError extends Error {
  constructor(
    readonly code: string,
    readonly status = 0,
  ) {
    super(code);
  }
}
export async function databaseRequest<T>(
  path = "",
  method = "GET",
  body?: unknown,
  signal?: AbortSignal,
  statusToken?: string,
): Promise<T> {
  try {
    return await requestJson<T>("/api/system/database" + path, {
      method,
      credentials: "same-origin",
      cache: "no-store",
      signal: AbortSignal.any([...(signal ? [signal] : []), AbortSignal.timeout(15000)]),
      headers: statusToken ? { "X-Panda-Database-Operation": statusToken } : undefined,
      body,
      error(status, payload) {
        const response = isRecord(payload) ? payload : {};
        const detail = isRecord(response.error) ? response.error : {};
        return new DatabaseRequestError(String(detail.code ?? response.code ?? "databaseUnavailable"), status);
      },
      validate(value) {
        return value !== null && typeof value === "object";
      },
    });
  } catch (error) {
    // The maintenance UI needs 401/403 even if an authentication gateway has supplied the body.
    if (error instanceof HttpJsonError) throw new DatabaseRequestError("databaseUnavailable", error.status);
    throw error;
  }
}
