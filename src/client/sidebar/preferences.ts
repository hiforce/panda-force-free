import { isRecord } from "../../shared/records.js";
import { storage, STORAGE_KEYS } from "../core/storage.js";

function readValue(key: string) {
  try {
    return JSON.parse(storage.get(key) || "null") as unknown;
  } catch {
    return null;
  }
}

function readPins(key: string) {
  const values = readValue(key);
  return new Set(Array.isArray(values) ? values.filter((id): id is string => typeof id === "string") : []);
}

export function createSidebarPreferences() {
  const pinnedProjects = readPins(STORAGE_KEYS.sidebarPinnedProjects);
  const pinnedSessions = readPins(STORAGE_KEYS.sidebarPinnedThreads);
  const saved = readValue(STORAGE_KEYS.sidebarProjectExpansion);
  const expansion = Object.assign(
    Object.create(null) as Record<string, boolean>,
    isRecord(saved) ? Object.fromEntries(Object.entries(saved).filter(([, value]) => typeof value === "boolean")) : {},
  );
  const limits = new Map<string, number>();
  const saveExpansion = () => storage.set(STORAGE_KEYS.sidebarProjectExpansion, JSON.stringify(expansion));
  const saveSessionPins = () => storage.set(STORAGE_KEYS.sidebarPinnedThreads, JSON.stringify([...pinnedSessions]));
  const saveProjectPins = () => storage.set(STORAGE_KEYS.sidebarPinnedProjects, JSON.stringify([...pinnedProjects]));

  return {
    pinnedProjects,
    pinnedSessions,
    expansion,
    limits,
    saveExpansion,
    setProjectPin(key: string, pinned: boolean) {
      if (pinned) pinnedProjects.add(key);
      else pinnedProjects.delete(key);
      saveProjectPins();
    },
    toggleSessionPin(id: string) {
      if (pinnedSessions.has(id)) pinnedSessions.delete(id);
      else pinnedSessions.add(id);
      saveSessionPins();
    },
    discardSessionPin(id: string) {
      pinnedSessions.delete(id);
      saveSessionPins();
    },
    rememberExpansion(key: string, expanded: boolean) {
      expansion[key] = expanded;
      saveExpansion();
    },
  };
}

export type SidebarPreferences = ReturnType<typeof createSidebarPreferences>;
