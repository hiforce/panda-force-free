import { requestJson } from "../core/http-json.js";
import { isRecord } from "../../shared/records.js";
import { isMessageId } from "../../shared/i18n/message-id.js";
import type { MessageId } from "../../shared/i18n/messages.js";
import {
  storageConnectionsPath,
  storageProviders,
  type StorageProvider,
  type RegisteredStorageConnection,
} from "../../shared/storage/connection-catalog.js";

const messages = new Set<MessageId>([
  "storageConnections.administrator",
  "storageConnections.invalid",
  "storageConnections.conflict",
  "storageConnections.unavailable",
]);
export function storageRequest<T>(
  body?: unknown,
  signal?: AbortSignal,
  validate?: (value: unknown) => boolean,
): Promise<T> {
  return requestJson(storageConnectionsPath, {
    method: body === undefined ? "GET" : "POST",
    cache: "no-store",
    signal: AbortSignal.any([...(signal ? [signal] : []), AbortSignal.timeout(15000)]),
    body,
    validate,
    error(_status, payload) {
      const detail = isRecord(payload) && isRecord(payload.error) ? payload.error : {};
      const id = detail.messageId;
      return new StorageConnectionError(isMessageId(id) && messages.has(id) ? id : "storageConnections.unavailable");
    },
  });
}
export class StorageConnectionError extends Error {
  constructor(readonly messageId: MessageId) {
    super(messageId);
  }
}

export async function listStorageConnections(
  signal: AbortSignal,
): Promise<{ connections: RegisteredStorageConnection[]; providers: StorageProvider[] }> {
  const value = await storageRequest<{ connections: RegisteredStorageConnection[]; providers?: unknown }>(
    undefined,
    signal,
    (result) => isRecord(result) && Array.isArray(result.connections),
  );
  // Older server versions omit the catalog. A present (even empty) catalog is authoritative.
  const providers = value.providers === undefined ? [...storageProviders] : value.providers;
  if (
    !Array.isArray(providers) ||
    !providers.every((provider) => storageProviders.some((item) => item === provider)) ||
    new Set(providers).size !== providers.length
  )
    throw new StorageConnectionError("storageConnections.unavailable");
  return { connections: value.connections, providers };
}
