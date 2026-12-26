import type { DataView } from "../../shared/data-view.js";
import type { SessionSummary } from "../../shared/engine/types.js";
import type { DirectoryEntry } from "../../shared/engine/session-discovery.js";
import type { Translate } from "../../shared/i18n/messages.js";
import type { BusinessProjects } from "../contracts/project-ports.js";
import { localizeText } from "../i18n/index.js";
import { storage, STORAGE_KEYS } from "../core/storage.js";
import { renderSidebarBrowserTabs } from "./tabs.js";
import { renderSessionFolders } from "./folders.js";

/** Owns discovery controls and paged reads; session rows remain a sidebar projection. */
export function createSidebarSessionBrowser({
  catalog,
  t,
  appendRows,
  directoryRoots,
  onError,
  onRender = () => {},
}: {
  catalog: Pick<
    BusinessProjects,
    "directoryIndex" | "history" | "projectForSession" | "wasHistorySessionRemoved" | "revision" | "historyRevision"
  >;
  t: Translate;
  directoryRoots(): readonly string[] | undefined;
  appendRows(container: HTMLElement, sessions: readonly DataView<SessionSummary>[]): void;
  onError(error: unknown): void;
  onRender?(): void;
}) {
  let view: "recent" | "folders" = storage.get(STORAGE_KEYS.sidebarUnassignedView) === "folders" ? "folders" : "recent";
  let host: HTMLElement | undefined;
  let recent: readonly DataView<SessionSummary>[] = [],
    search = "",
    directories: readonly DirectoryEntry[] | null = null,
    indexRead: symbol | null = null,
    shape = "",
    indexFailed = false,
    catalogRevision = -1;
  const expanded = new Set<string>();
  type FolderPage = { sessions: SessionSummary[]; cursor: string | null; busy: boolean; failed: boolean };
  const pages = new Map<string, FolderPage>();
  const assigned = (session: DataView<SessionSummary>) => Boolean(catalog.projectForSession(session.id));
  function focusView() {
    host?.querySelector<HTMLElement>(`[data-session-browse-view="${view}"]`)?.focus();
  }
  async function readIndex() {
    if (indexRead || !host) return;
    const requested = Symbol();
    indexRead = requested;
    indexFailed = false;
    render();
    try {
      const result = await catalog.directoryIndex.read();
      if (indexRead === requested) directories = result;
    } catch (error) {
      if (indexRead !== requested) return;
      indexFailed = true;
      onError(error);
    } finally {
      if (indexRead === requested) {
        indexRead = null;
        render();
      }
    }
  }
  async function load(path: string, page: FolderPage) {
    try {
      const result = await catalog.history({ directory: path, search, cursor: page.cursor || "" });
      if (pages.get(path) !== page) return;
      page.sessions = [
        ...new Map([...page.sessions, ...result.sessions].map((session) => [session.id, session])).values(),
      ];
      page.cursor = result.nextCursor;
    } catch {
      if (pages.get(path) === page) page.failed = true;
    } finally {
      if (pages.get(path) === page) {
        page.busy = false;
        render();
      }
    }
  }
  function toggleDirectory(path: string) {
    if (expanded.has(path)) expanded.delete(path);
    else expanded.add(path);
    render();
    host
      ?.querySelector<HTMLButtonElement>(`[data-session-directory="${CSS.escape(path)}"]`)
      ?.focus({ preventScroll: true });
  }
  function renderExpanded(body: HTMLElement, path: string) {
    let page = pages.get(path);
    if (!page) {
      const initial = { sessions: [], cursor: null, busy: true, failed: false };
      pages.set(path, initial);
      page = initial;
      queueMicrotask(() => {
        if (pages.get(path) === initial) void load(path, initial);
      });
    }
    const current = page;
    body.setAttribute("aria-busy", String(current.busy));
    const shown = current.sessions.filter(
      (session) => !assigned(session) && !catalog.wasHistorySessionRemoved(session.id),
    );
    appendRows(body, shown);
    if (current.busy || current.failed) {
      const status = document.createElement("p");
      status.setAttribute("role", "status");
      localizeText(status, current.busy ? "workbench.loadingSessions" : "errors.couldNotLoadSessions", undefined, t);
      body.append(status);
    } else if (!current.cursor && !shown.length) {
      const empty = document.createElement("p");
      localizeText(empty, "common.noMatchingSessions", undefined, t);
      body.append(empty);
    }
    if (!current.busy && (current.failed || current.cursor)) {
      const next = document.createElement("button");
      next.type = "button";
      next.className = "sidebar-sessions-more";
      localizeText(next, current.failed ? "common.retry" : "projects.loadOlderSessions", undefined, t);
      next.onclick = () => {
        if (current.busy) return;
        current.busy = true;
        current.failed = false;
        render();
        void load(path, current);
      };
      body.append(next);
    }
  }
  function selectView(next: "recent" | "folders") {
    view = next;
    storage.set(STORAGE_KEYS.sidebarUnassignedView, view);
    render();
    focusView();
    if (view === "folders" && !directories && !indexRead && !indexFailed) void readIndex();
  }
  function render() {
    if (!host) return;
    renderSidebarBrowserTabs(host, view, t, selectView, (body) => {
      if (view === "recent") {
        appendRows(body, recent.slice(0, 10));
        if (!recent.length) localizeText(body, "common.noMatchingSessions", undefined, t);
      } else if (!directories) {
        localizeText(body, indexRead ? "sessions.loadingDirectories" : "sessions.directoryLoadFailed", undefined, t);
        if (!indexRead) {
          const retry = document.createElement("button");
          retry.type = "button";
          retry.className = "sidebar-sessions-more";
          localizeText(retry, "common.retry", undefined, t);
          retry.onclick = () => void readIndex();
          body.append(retry);
        }
      } else {
        const count = renderSessionFolders({
          root: body,
          entries: directories,
          roots: directoryRoots(),
          expanded,
          search,
          t,
          toggle: toggleDirectory,
          renderExpanded,
        });
        if (!count) localizeText(body, "common.noMatchingSessions", undefined, t);
      }
    });
    if (host.isConnected) onRender();
  }
  return {
    detach() {
      host = undefined;
      indexRead = null;
      indexFailed = false;
      directories = null;
      pages.clear();
    },
    render(container: HTMLElement, threads: readonly DataView<SessionSummary>[], query = "") {
      host = container;
      recent = threads;
      if (search !== query) pages.clear();
      search = query;
      const nextShape = JSON.stringify([catalog.historyRevision, threads.map(({ id, cwd }) => [id, cwd || ""]).sort()]);
      if (shape !== nextShape || catalogRevision !== catalog.revision) {
        if (shape && shape !== nextShape) catalog.directoryIndex.invalidate();
        shape = nextShape;
        catalogRevision = catalog.revision;
        directories = null;
        indexRead = null;
        pages.clear();
        indexFailed = false;
      }
      render();
      if (view === "folders" && !directories && !indexRead && !indexFailed) void readIndex();
    },
  };
}
