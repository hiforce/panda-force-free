import { stripSessionSkillPreview } from "../../shared/session-skills.js";
import { stripAttachmentWorkspacePreview } from "../../shared/attachment-workspace.js";
import { projectVisibilityState } from "../../shared/project-visibility.js";
import { isRecord } from "../../shared/records.js";
import type { SessionSummary } from "../../shared/engine/types.js";
import type { SidebarRepository, SidebarSnapshot } from "../contracts/repositories.js";

const MAX_BYTES = 64 * 1024;
const TTL_MS = 48 * 60 * 60 * 1000;

interface CacheOptions {
  storage: {
    get(key: string): string | null;
    set(key: string, value: string): unknown;
    remove(key: string): unknown;
  };
  key: string;
  now?: () => number;
}

type StoredSidebar = SidebarSnapshot & { version: 1; updatedAt: number };
const textFields = ["name", "preview", "cwd", "model", "modelProvider", "reasoningEffort"] as const;
const timestampFields = ["createdAt", "updatedAt", "recencyAt", "lastActivityAt"] as const;

function storedSession(value: unknown, source: "disk" | "live"): SessionSummary | null {
  if (!isRecord(value) || typeof value.id !== "string" || !value.id || value.id.length > 256) return null;
  if (
    source === "disk" &&
    ((value.status && (!isRecord(value.status) || typeof value.status.type !== "string")) ||
      textFields.some((field) => value[field] != null && typeof value[field] !== "string"))
  )
    return null;
  const summary: SessionSummary = { id: value.id };
  for (const field of textFields) {
    const text = value[field];
    if (typeof text === "string")
      summary[field] = (
        field === "preview" ? stripSessionSkillPreview(stripAttachmentWorkspacePreview(text)) : text
      ).slice(0, field === "cwd" ? 2048 : 240);
  }
  for (const field of timestampFields) {
    const timestamp = value[field];
    if (typeof timestamp === "number" && Number.isFinite(timestamp)) summary[field] = timestamp;
  }
  if (typeof value.projectless === "boolean") summary.projectless = value.projectless;
  if (typeof value.canAcceptDirectInput === "boolean") summary.canAcceptDirectInput = value.canAcceptDirectInput;
  if (isRecord(value.status) && typeof value.status.type === "string") summary.status = { type: value.status.type };
  return summary;
}

function readSidebar(raw: string | null, now: number): StoredSidebar | null {
  if (!raw || raw.length > MAX_BYTES) return null;
  const data: unknown = JSON.parse(raw);
  if (
    !isRecord(data) ||
    data.version !== 1 ||
    !Array.isArray(data.threads) ||
    data.threads.length > 50 ||
    typeof data.home !== "string" ||
    typeof data.updatedAt !== "number" ||
    !Number.isFinite(data.updatedAt) ||
    data.updatedAt > now + 300_000 ||
    now - data.updatedAt >= TTL_MS
  )
    return null;
  const threads = data.threads.map((thread) => storedSession(thread, "disk"));
  if (threads.some((thread) => thread === null)) return null;
  return {
    version: 1,
    home: data.home,
    updatedAt: data.updatedAt,
    threads: threads.filter((thread) => thread !== null),
    visibility: projectVisibilityState(data.visibility, { allowExtensions: true }),
  };
}

// Store only the small, visible session list. Chat items stay in IndexedDB.
export function createSidebarCache({ storage, key, now = Date.now }: CacheOptions): SidebarRepository {
  let cached: StoredSidebar | null = null;
  let disabled = false;
  try {
    cached = readSidebar(storage.get(key), now());
  } catch {}
  let hasThreads = Boolean(cached);
  const write = () => {
    if (!cached?.visibility || !hasThreads) return;
    const text = JSON.stringify(cached);
    if (new TextEncoder().encode(text).length <= MAX_BYTES) storage.set(key, text);
    else storage.remove(key);
  };
  return {
    read: () => cached,
    saveThreads(threads, home = "") {
      if (disabled) return;
      hasThreads = true;
      cached = {
        ...cached,
        version: 1,
        home,
        updatedAt: now(),
        threads: threads
          .slice(0, 50)
          .map((thread) => storedSession(thread, "live"))
          .filter((thread) => thread !== null),
      };
      write();
    },
    saveVisibility(visibility) {
      if (disabled) return;
      cached = { version: 1, home: "", updatedAt: now(), threads: [], ...cached, visibility };
      write();
    },
    remove(id) {
      if (!cached || disabled) return;
      cached = { ...cached, threads: cached.threads.filter((thread) => thread.id !== id) };
      write();
    },
    clear({ disableWrites = false } = {}) {
      cached = null;
      hasThreads = false;
      disabled = disableWrites;
      storage.remove(key);
    },
  };
}
