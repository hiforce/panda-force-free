import { migrateBrowserState } from "./legacy-browser-state.js";
migrateBrowserState();

/**
 * Single access layer for persisted browser state (audit §3.1/§3.7).
 * All localStorage reads and writes go through here so quota or privacy-mode
 * failures degrade gracefully and every key is declared in one place.
 */
export const STORAGE_KEYS = {
  layout: "panda-force-layout",
  memoryMapLayout: "panda-force-memory-map-layout",
  sidebarOpen: "panda-force-sidebar-open",
  sidebarWidth: "panda-force-sidebar-width",
  sessionDetailsOpen: "panda-force-session-details-open",
  composerDrafts: "panda-force-composer-drafts",
  composerDisclosureFor: (identity: string) => `panda-force-composer-disclosure:${encodeURIComponent(identity)}`,
  creationSessionFor: (identity: string, key: string) =>
    "panda-force-creation-session:" + JSON.stringify([identity, key]),
  creationSnapshotFor: (identity: string, key: string) =>
    `panda-force-creation-snapshot:${encodeURIComponent(identity)}:${encodeURIComponent(key)}`,
  skillCategoriesFor: (identity: string) => `panda-force-skill-categories:${encodeURIComponent(identity)}`,
  creationFollowUpFor: (identity: string, scope: string, task: string) =>
    `panda-force-creation-follow-up:${encodeURIComponent(identity)}:${scope}:${task}`,
  activeThread: "panda-force-active-thread",
  sidebarUnassignedView: "panda-force-sidebar-unassigned-view",
  sidebarProjectExpansion: "panda-force-sidebar-project-expansion",
  sidebarPinnedProjects: "panda-force-sidebar-pinned-projects",
  sidebarPinnedThreads: "panda-force-sidebar-pinned-threads",
  sidebarSnapshot: "panda-force-sidebar-snapshot-v1",
  sessionModelCache: "panda-force-session-model-cache",
  taskNotify: "panda-force-task-notify",
  model: "panda-force-model",
  project: "panda-force-project",
  permissionMode: "panda-force-permission-mode",
  permissionFullAccess: "panda-force-permission-full-access",
  reviewPreferences: "panda-force-review-preferences",
  projectDirectoryFor: (identity: string) => `panda-force-project-directory:${encodeURIComponent(identity)}`,
  workspaceToolsFor: (identity: string) => `panda-force-workspace-tools:${encodeURIComponent(identity)}`,
  sessionToolsFor: (identity: string) => `panda-force-session-tools:${encodeURIComponent(identity)}`,
  sessionToolDataFor: (identity: string, session: string) =>
    `panda-force-session-tool-data:${encodeURIComponent(identity)}:${encodeURIComponent(session)}`,
  documentDraftFor: (identity: string, document: string) =>
    `panda-force-document-draft:${encodeURIComponent(identity)}:${encodeURIComponent(document)}`,
  documentTreeFor: (identity: string, project: string) =>
    `panda-force-document-tree:${encodeURIComponent(identity)}:${encodeURIComponent(project)}`,
  documentSelectionFor: (identity: string, project: string) =>
    `panda-force-document-selection:${encodeURIComponent(identity)}:${encodeURIComponent(project)}`,
  documentTreeCommandFor: (identity: string, project: string) =>
    `panda-force-document-tree-command:${encodeURIComponent(identity)}:${encodeURIComponent(project)}`,
  documentPublicationCommandFor: (identity: string, project: string) =>
    `panda-force-document-publication-command:${encodeURIComponent(identity)}:${encodeURIComponent(project)}`,
  effortFor: (model: string) => `panda-force-effort:${model}`,
};

export const storage = {
  getSessionJson(key: string, fallback: unknown): unknown {
    try {
      const raw = sessionStorage.getItem(key);
      return raw == null ? fallback : JSON.parse(raw);
    } catch {
      return fallback;
    }
  },
  setSessionJson(key: string, value: unknown) {
    try {
      sessionStorage.setItem(key, JSON.stringify(value));
    } catch {}
  },
  removeSession(key: string) {
    try {
      sessionStorage.removeItem(key);
    } catch {}
  },
  get(key: string) {
    try {
      return localStorage.getItem(key);
    } catch {
      return null;
    }
  },
  set(key: string, value: string) {
    try {
      localStorage.setItem(key, value);
    } catch {}
  },
  remove(key: string) {
    try {
      localStorage.removeItem(key);
    } catch {}
  },
  getJson(key: string, fallback: unknown): unknown {
    try {
      const raw = localStorage.getItem(key);
      return raw == null ? fallback : JSON.parse(raw);
    } catch {
      return fallback;
    }
  },
  setJson(key: string, value: unknown) {
    try {
      localStorage.setItem(key, JSON.stringify(value));
    } catch {}
  },
};

/** Document mutation recovery must fail visibly before a request when browser storage is unavailable. */
export const documentRecoveryStorage = {
  getItem(key: string) {
    return sessionStorage.getItem(key);
  },
  setItem(key: string, value: string) {
    sessionStorage.setItem(key, value);
  },
  removeItem(key: string) {
    sessionStorage.removeItem(key);
  },
};
