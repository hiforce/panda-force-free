import { HttpJsonError, requestJson } from "../core/http-json.js";
import { isRecord } from "../../shared/records.js";
import { originalStorageErrorMessages } from "../../shared/storage/messages.js";
import type { OriginalStorageErrorCode, OriginalStorageMutation } from "../../shared/storage/contracts.js";
export class OriginalStorageRequestError extends Error {
  constructor(
    readonly code: OriginalStorageErrorCode,
    readonly status = 0,
  ) {
    super(code);
  }
}
function revision(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function settings(value: unknown): value is Record<string, unknown> & { revision: number } {
  return (
    isRecord(value) &&
    value.schema === 1 &&
    revision(value.revision) &&
    (value.mode === "local" || value.mode === "s3") &&
    Array.isArray(value.kinds) &&
    Array.isArray(value.profiles)
  );
}

function operation(value: unknown, id: string) {
  if (value === null) return true;
  if (!isRecord(value) || value.id !== id || !revision(value.currentRevision)) return false;
  if (value.state === "saved") return revision(value.savedRevision) && value.currentRevision >= value.savedRevision;
  return (value.state === "not-saved" || value.state === "pending") && value.savedRevision === null;
}

export async function originalStorageRequest<T>(
  path = "",
  body?: OriginalStorageMutation,
  signal?: AbortSignal,
): Promise<T> {
  return requestJson<T>("/api/system/storage" + path, {
    method: body === undefined ? "GET" : "POST",
    credentials: "same-origin",
    cache: "no-store",
    signal: AbortSignal.any([...(signal ? [signal] : []), AbortSignal.timeout(15000)]),
    body,
    error(status, payload) {
      const detail = isRecord(payload) && isRecord(payload.error) ? payload.error : {};
      const code = detail.code;
      // Only a storage error envelope can end recovery for a submitted mutation.
      return typeof code === "string" && Object.hasOwn(originalStorageErrorMessages, code)
        ? new OriginalStorageRequestError(code as OriginalStorageErrorCode, status)
        : new HttpJsonError(status, null, "invalidResponse");
    },
    validate(value) {
      if (body !== undefined) {
        return (
          isRecord(value) &&
          value.savedRevision === body.revision + 1 &&
          settings(value.settings) &&
          value.settings.revision >= value.savedRevision
        );
      }
      const prefix = "/operations/";
      return path.startsWith(prefix) ? operation(value, path.slice(prefix.length)) : settings(value);
    },
  });
}
