import { isMessageId, getBrowserI18n, localizeText, setOpaqueText } from "../i18n/index.js";
import { closestElement, findElement, findElements, requireElement } from "../core/dom.js";
import { requestJson } from "../core/http-json.js";
import { searchLocalFiles } from "./local-api.js";
import { httpErrorText } from "../i18n/errors.js";
import { createFileTreeView, fileName } from "./files-panel-view.js";
import { createFilesGitView } from "./files-git-view.js";
import type { Translate } from "../../shared/i18n/messages.js";
import type { FileTreeListing, FilePreviewReference, GitStatusResult, ScopedGitFile } from "./files-panel-types.js";

interface FilesPanelOptions {
  t?: Translate;
  onOpenFile?(file: FilePreviewReference): void;
  onChooseProject?(): void;
  shortPath?(value: string): string;
}

function scopedGitFiles(directory: string, result: GitStatusResult): ScopedGitFile[] {
  const root = String(result.root || "")
    .replaceAll("\\", "/")
    .replace(/\/$/, "");
  const cwd = String(directory || "")
    .replaceAll("\\", "/")
    .replace(/\/$/, "");
  const scope = root && (cwd === root || cwd.startsWith(`${root}/`)) ? cwd.slice(root.length).replace(/^\/+/, "") : "";
  return (result.entries || []).flatMap((entry) => {
    const repoPath = String(entry.path || "").replaceAll("\\", "/");
    if (!repoPath) return [];
    if (scope && repoPath !== scope && !repoPath.startsWith(`${scope}/`)) return [];
    const path = scope ? repoPath.slice(scope.length).replace(/^\/+/, "") : repoPath;
    return path ? [{ ...entry, path, repoPath }] : [];
  });
}

export function createFilesPanel({
  t = getBrowserI18n().t,
  onOpenFile = () => {},
  onChooseProject = () => {},
  shortPath = (value) => value,
}: FilesPanelOptions = {}) {
  const panel = requireElement("#filesPanel");
  const title = requireElement("#filesPanelTitle");
  const pathLabel = requireElement("#filesPanelPath");
  const searchInput = requireElement("#filesSearch");
  const searchClear = requireElement("#filesSearchClear");
  const refresh = requireElement("#filesPanelRefresh");
  const status = requireElement("#filesPanelStatus");
  const tree = requireElement("#filesTree");
  const viewButtons = [...findElements("[data-files-view]")];
  const gitViewButton = findElement('[data-files-view="git"]');
  const gitCount = requireElement("#filesGitCount");
  if (!panel || !title || !pathLabel || !searchInput || !searchClear || !refresh || !status || !tree) return null;

  const state = {
    cwd: "",
    view: "files",
    expanded: new Set<string>(),
    gitExpanded: new Set(["changes", "unversioned"]),
    loaded: new Map<string, FileTreeListing>(),
    gitStatus: new Map<string, ScopedGitFile>(),
    gitEntries: [] as ScopedGitFile[],
    gitAvailable: false,
    requestId: 0,
    gitRequestId: 0,
    searchRequestId: 0,
    searchTimer: null as ReturnType<typeof setTimeout> | null,
  };

  const { emptyState, renderEntry, renderTree } = createFileTreeView({ t, tree, state, onOpenFile, toggleDirectory });
  const { renderGitTree, resetGitExpansion } = createFilesGitView({ t, tree, gitCount, state, emptyState, onOpenFile });

  function setStatus(message = "") {
    setOpaqueText(status, message && isMessageId(message) ? t(message) : message);
    status.hidden = !message;
  }

  function setGitViewAvailable(available: boolean) {
    if (gitViewButton) gitViewButton.hidden = !available;
    if (available || state.view !== "git") return;
    state.view = "files";
    cancelSearch();
    const search = closestElement(".files-search", searchInput);
    if (search) search.hidden = false;
    viewButtons.forEach((button) => {
      const active = button.dataset.filesView === "files";
      button.classList.toggle("active", active);
      button.setAttribute("aria-selected", String(active));
    });
    localizeText(title, "common.files", undefined, t);
    renderTree(state.loaded.get("") || { entries: [] });
  }

  async function loadDirectory(path = "", { force = false } = {}) {
    if (!state.cwd) {
      emptyState("common.chooseAProjectToBrowseFiles", {
        label: "common.chooseProjectFolder",
        onClick: onChooseProject,
      });
      return;
    }
    if (!force && state.loaded.has(path)) return state.loaded.get(path);
    const requestId = ++state.requestId;
    setStatus("common.loadingFiles");
    try {
      const query = new URLSearchParams({ cwd: state.cwd, path });
      const result = await requestJson<FileTreeListing>(`/api/workspace/tree?${query}`, { cache: "no-store" });
      if (requestId !== state.requestId) return null;
      state.loaded.set(result.path || path, result);
      setStatus("");
      if (state.view === "files") {
        if (path === "") renderTree(result);
        else renderTree(state.loaded.get("") || { entries: [] });
      }
      return result;
    } catch (error) {
      if (requestId !== state.requestId) return null;
      setStatus(httpErrorText(error, t, "errors.couldNotLoadFiles"));
      if (path === "" && state.view === "files") emptyState("errors.couldNotLoadFiles");
      return null;
    }
  }

  async function loadGitStatus() {
    const requestId = ++state.gitRequestId;
    if (!state.cwd) {
      state.gitEntries = [];
      state.gitStatus.clear();
      state.gitAvailable = false;
      setGitViewAvailable(false);
      if (state.view === "git") renderGitTree();
      return;
    }
    try {
      const result = await requestJson<GitStatusResult>(`/api/git/status?${new URLSearchParams({ cwd: state.cwd })}`, {
        cache: "no-store",
      });
      if (requestId !== state.gitRequestId) return;
      state.gitEntries = scopedGitFiles(state.cwd, result);
      state.gitStatus = new Map(state.gitEntries.map((entry) => [entry.path, entry]));
      state.gitAvailable = true;
      setGitViewAvailable(true);
      resetGitExpansion();
      if (state.view === "git") renderGitTree();
    } catch {
      if (requestId !== state.gitRequestId) return;
      state.gitEntries = [];
      state.gitStatus.clear();
      state.gitAvailable = false;
      setGitViewAvailable(false);
      if (state.view === "git") renderGitTree();
    }
  }

  async function toggleDirectory(path: string) {
    if (state.expanded.has(path)) state.expanded.delete(path);
    else state.expanded.add(path);
    renderTree(state.loaded.get("") || { entries: [] });
    if (state.expanded.has(path)) await loadDirectory(path);
  }

  async function runSearch(query: string) {
    const value = query.trim();
    searchClear.hidden = !value;
    if (!value) {
      setStatus("");
      renderTree(state.loaded.get("") || { entries: [] });
      return;
    }
    const requestId = state.searchRequestId;
    setStatus("common.searchingFiles");
    try {
      const result = await searchLocalFiles(state.cwd, value);
      if (requestId !== state.searchRequestId || searchInput.value.trim() !== value) return;
      setStatus(result.items?.length ? "" : "common.noFilesFound");
      tree.replaceChildren();
      for (const entry of result.items || [])
        tree.append(
          renderEntry({
            ...entry,
            name: fileName(entry.path),
            searchResult: true,
            kind: entry.kind === "folder" ? "directory" : "file",
          }),
        );
    } catch (error) {
      if (requestId !== state.searchRequestId) return;
      setStatus(httpErrorText(error, t, "errors.couldNotLoadFiles"));
      tree.replaceChildren();
    }
  }

  function cancelSearch() {
    clearTimeout(state.searchTimer ?? undefined);
    state.searchRequestId += 1;
  }

  searchInput.addEventListener("input", () => {
    cancelSearch();
    state.searchTimer = setTimeout(() => runSearch(searchInput.value), 180);
  });
  searchClear.onclick = () => {
    cancelSearch();
    searchInput.value = "";
    runSearch("");
    searchInput.focus();
  };
  viewButtons.forEach((button) =>
    button.addEventListener("click", () => {
      const view = button.dataset.filesView;
      if (!view || view === state.view) return;
      state.view = view;
      cancelSearch();
      viewButtons.forEach((item) => {
        const active = item === button;
        item.classList.toggle("active", active);
        item.setAttribute("aria-selected", String(active));
      });
      const gitView = view === "git";
      searchInput.value = "";
      searchClear.hidden = true;
      const search = closestElement(".files-search", searchInput);
      if (search) search.hidden = gitView;
      localizeText(title, gitView ? "common.gitChanges" : "common.files", undefined, t);
      if (gitView) renderGitTree();
      else renderTree(state.loaded.get("") || { entries: [] });
    }),
  );
  async function reloadDirectory() {
    const git = loadGitStatus();
    const requestId = state.gitRequestId;
    await git;
    if (requestId === state.gitRequestId) await loadDirectory("");
  }

  refresh.onclick = () => {
    state.loaded.clear();
    state.expanded.clear();
    void reloadDirectory();
  };

  function open({ cwd = "" }: { cwd?: string; project?: string } = {}) {
    state.cwd = cwd;
    state.view = "files";
    state.loaded.clear();
    state.gitStatus.clear();
    state.gitEntries = [];
    state.gitExpanded = new Set(["changes", "unversioned"]);
    state.gitAvailable = false;
    setGitViewAvailable(false);
    state.expanded.clear();
    state.requestId += 1;
    state.gitRequestId += 1;
    cancelSearch();
    searchInput.value = "";
    searchClear.hidden = true;
    const search = closestElement(".files-search", searchInput);
    if (search) search.hidden = false;
    viewButtons.forEach((button, index) => {
      const active = index === 0;
      button.classList.toggle("active", active);
      button.setAttribute("aria-selected", String(active));
    });
    localizeText(title, "common.files", undefined, t);
    setOpaqueText(pathLabel, shortPath(cwd));
    setStatus("");
    if (!cwd) {
      emptyState("common.chooseAProjectToBrowseFiles", {
        label: "common.chooseProjectFolder",
        onClick: onChooseProject,
      });
      return;
    }
    void reloadDirectory();
  }

  function close() {
    cancelSearch();
    state.requestId += 1;
    state.gitRequestId += 1;
  }

  return {
    open,
    close,
    get isOpen() {
      return !panel.hidden;
    },
  };
}
