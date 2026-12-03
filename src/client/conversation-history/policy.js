// @ts-check

import { threadLastActivityAt } from "../../shared/engine/session-activity.js";
export { threadLastActivityAt };

// Recency and expiration have one policy shared by memory and persistent adapters.
export const CONVERSATION_CACHE_TTL_MS = 48 * 60 * 60 * 1000;
/** @param {object} thread @param {{now?: number; cachedAt?: number}} [clock] */
export function isConversationCacheExpired(thread, { now = Date.now(), cachedAt = now } = {}) {
  return now - (threadLastActivityAt(thread) * 1000 || cachedAt) >= CONVERSATION_CACHE_TTL_MS;
}
