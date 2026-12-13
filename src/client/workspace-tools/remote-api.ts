import { createJsonRequester } from "../core/http-json.js";
import { isRecord } from "../../shared/records.js";
import {
  REMOTE_CONNECTIONS_PATH,
  REMOTE_HOST_KEY_PATH,
  REMOTE_PROJECT_PATH,
  type RemoteHost,
  type RemoteHostKey,
  type RemoteConnection,
  type RemoteConnectionInput,
} from "../../shared/workspace-tools/remote.js";
import type { MessageId } from "../../shared/i18n/messages.js";
import { isMessageId } from "../../shared/i18n/message-id.js";

export class RemoteApiError extends Error {
  constructor(
    readonly status: number,
    readonly messageId: MessageId,
  ) {
    super(messageId);
  }
}

const requestRemote = createJsonRequester({
  method: "GET",
  cache: "no-store",
  timeoutMs: 20000,
  error(status, payload) {
    const id = isRecord(payload) ? payload.messageId : null;
    return new RemoteApiError(status, isMessageId(id) && id.startsWith("remoteTools.") ? id : remoteFallback(status));
  },
  invalidResponse: (status) => new RemoteApiError(status, remoteFallback(status)),
});

function remoteFallback(status: number): MessageId {
  return status === 401 || status === 403 ? "remoteTools.denied" : "remoteTools.unavailable";
}

export const remoteApi = {
  project: <T>(body: Record<string, unknown>, signal: AbortSignal) =>
    requestRemote<T>(REMOTE_PROJECT_PATH, { method: "POST", body, signal }),
  list: (signal: AbortSignal) => requestRemote<{ items: RemoteConnection[] }>(REMOTE_CONNECTIONS_PATH, { signal }),
  detail: (id: string, signal?: AbortSignal) =>
    requestRemote<{ connection: RemoteConnection }>(REMOTE_CONNECTIONS_PATH, {
      query: new URLSearchParams({ id }),
      signal,
    }),
  hostKey: (target: RemoteHost, signal: AbortSignal) =>
    requestRemote<RemoteHostKey>(REMOTE_HOST_KEY_PATH, { method: "POST", body: target, signal }),
  save: (profile: RemoteConnectionInput) =>
    requestRemote<{ connection: RemoteConnection }>(REMOTE_CONNECTIONS_PATH, { method: "POST", body: profile }),
  remove: ({ id, version }: RemoteConnection) =>
    requestRemote<{ removed: true }>(REMOTE_CONNECTIONS_PATH, { method: "DELETE", body: { id, version } }),
};
