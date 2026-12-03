// Move preferences and drafts once; never overwrite an explicit new preference.
export function migrateBrowserState(target?: Storage | null) {
  try {
    const storage = target || globalThis.localStorage;
    const prefix = "codex-webui-";
    const keys = Array.from({ length: storage.length }, (_, index) => storage.key(index));
    for (const key of keys) {
      if (!key?.startsWith(prefix)) continue;
      const canonical = "panda-force-" + key.slice(prefix.length);
      const value = storage.getItem(key);
      if (storage.getItem(canonical) === null && value !== null) storage.setItem(canonical, value);
      // Preserve the old value if quota/privacy restrictions prevented the copy.
      if (storage.getItem(canonical) !== null) storage.removeItem(key);
    }
  } catch {
    // Browsers that deny storage keep operating without persisted preferences.
  }
}
