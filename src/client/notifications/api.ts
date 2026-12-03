import type { NotificationItem, NotificationPage, NotificationPreview } from "../../shared/notifications/contracts.js";
import { requestJson } from "../core/http-json.js";

function json<T>(path: string, signal: AbortSignal, body?: unknown): Promise<T> {
  return requestJson("/api/notifications" + path, {
    cache: "no-store",
    signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]),
    method: body === undefined ? "GET" : "POST",
    body,
    error: () => new Error("Notification request failed"),
  });
}

export const notificationApi = {
  preview: (signal: AbortSignal) => json<NotificationPreview>("?view=preview", signal),
  history: (cursor: string | null, signal: AbortSignal) =>
    json<NotificationPage>("?" + new URLSearchParams({ view: "history", ...(cursor ? { cursor } : {}) }), signal),
  read: ({ source, id }: NotificationItem, signal: AbortSignal) => json("/read", signal, { source, id }),
};
