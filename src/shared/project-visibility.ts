import { isRecord } from "./records.js";

export interface ProjectVisibility {
  revision: number;
  hiddenProjects: Record<string, { hiddenAt: number }>;
}

// Use the same lexical path identity in the browser and the visibility store.
export function normalizeProjectPath(value: unknown, home = "") {
  if (typeof value !== "string" || !value || value.includes("\0")) return null;
  const path = value === "~" || value.startsWith("~/") ? home + value.slice(1) : value;
  if (!path.startsWith("/")) return null;
  const parts: string[] = [];
  for (const part of path.split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") parts.pop();
    else parts.push(part);
  }
  return "/" + parts.join("/");
}

// Visibility identities include explicit product projects and legacy folder paths.
export function normalizeProjectVisibilityKey(value: unknown, home = "") {
  if (typeof value === "string" && /^project:[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/.test(value)) return value;
  return normalizeProjectPath(value, home);
}

/** Existing local state may carry extensions; imports still require the exact persisted shape. */
export function projectVisibilityState(value: unknown, { allowExtensions = false } = {}): ProjectVisibility {
  if (
    !isRecord(value) ||
    (!allowExtensions && Object.keys(value).some((key) => !["revision", "hiddenProjects"].includes(key))) ||
    typeof value.revision !== "number" ||
    !Number.isSafeInteger(value.revision) ||
    value.revision < 0 ||
    !isRecord(value.hiddenProjects)
  )
    throw Error("Invalid project visibility store");
  const hiddenProjects: ProjectVisibility["hiddenProjects"] = {};
  for (const [key, entry] of Object.entries(value.hiddenProjects)) {
    if (
      normalizeProjectVisibilityKey(key) !== key ||
      !isRecord(entry) ||
      (!allowExtensions && Object.keys(entry).some((key) => key !== "hiddenAt")) ||
      typeof entry.hiddenAt !== "number" ||
      !Number.isSafeInteger(entry.hiddenAt) ||
      entry.hiddenAt <= 0 ||
      entry.hiddenAt > value.revision
    )
      throw Error("Invalid hidden project");
    hiddenProjects[key] = { ...entry, hiddenAt: entry.hiddenAt };
  }
  return { revision: value.revision, hiddenProjects };
}
