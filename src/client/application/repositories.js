// @ts-check

import { createConversationCache } from "../conversation-history/cache.js";
import { createConversationRepository } from "../conversation-history/repository.js";
import { createSidebarCache } from "../sidebar/cache.js";
import { storage, STORAGE_KEYS } from "../core/storage.js";

// Constructs memory/persistent history and sidebar caches with one lifecycle.
/** @param {import("./ports.js").FeatureOptions<"mutations" | "sessions" | "identity", never, "repositories">} options */
export function assembleRepositories({ mutations, sessions, identity }) {
  const persistentConversationCache = createConversationCache({ identity });
  const conversations = createConversationRepository({
    persistent: persistentConversationCache,
  });
  const sidebarCache = createSidebarCache({
    storage,
    key: STORAGE_KEYS.sidebarSnapshot,
  });
  const cachedSidebar = sidebarCache.read();
  /** @type {import("../contracts/features.js").RepositoriesPort["cacheConversation"]} */
  const cacheConversation = (thread) => conversations.remember(thread);
  /** @param {string} id */
  const evictConversationMemory = (id) => conversations.forget(id);
  const pruneConversationCaches = () => void conversations.prune();
  function restoreSidebar() {
    if (!cachedSidebar) return;
    sessions.replaceThreads(cachedSidebar.threads);
    mutations.edit("config", (record) => (record.home = cachedSidebar.home || ""));
  }
  return {
    conversations,
    cachedSidebar,
    restoreSidebar,
    pruneConversationCaches,
    cacheConversation,
    sidebarCache,
    evictConversationMemory,
    persistentConversationCache,
  };
}
