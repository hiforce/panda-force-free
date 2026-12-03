import { localizeAttribute, localizeText, setMessageHtml, setOpaqueAttribute, setOpaqueText } from "../i18n/index.js";
import { codexIcon } from "../core/codex-icons.js";
import type { Translate } from "../../shared/i18n/messages.js";
import type { FileTreeEntry, FileTreeListing, FilePreviewReference, ScopedGitFile } from "./files-panel-types.js";

const MAX_FILE_PREVIEW_BYTES = 512 * 1024;

export function fileName(path = "") {
  return String(path).split("/").filter(Boolean).at(-1) || path || "Files";
}
function formatBytes(size?: number) {
  if (typeof size !== "number" || !Number.isFinite(size)) return "";
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${Math.round(size / 1024)} KB`;
  return `${(size / (1024 * 1024)).toFixed(1)} MB`;
}

export function createFileTreeView({
  t,
  tree,
  state,
  onOpenFile,
  toggleDirectory,
}: {
  t: Translate;
  tree: HTMLElement;
  state: Readonly<{
    cwd: string;
    expanded: ReadonlySet<string>;
    loaded: ReadonlyMap<string, FileTreeListing>;
    gitAvailable: boolean;
    gitStatus: ReadonlyMap<string, ScopedGitFile>;
  }>;
  onOpenFile(file: FilePreviewReference): void;
  toggleDirectory(path: string): void | Promise<void>;
}) {
  function emptyState(message: string, action: { label: string; onClick: () => void } | null = null) {
    tree.replaceChildren();
    const wrapper = document.createElement("div");
    wrapper.className = "files-empty";
    const text = document.createElement("p");
    localizeText(text, message, undefined, t);
    wrapper.append(text);
    if (action) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "files-empty-action";
      localizeText(button, action.label, undefined, t);
      button.onclick = action.onClick;
      wrapper.append(button);
    }
    tree.append(wrapper);
  }

  function renderEntry(entry: FileTreeEntry, depth = 0): HTMLElement {
    const git = state.gitStatus.get(entry.path);
    const row = document.createElement("div");
    row.className = "files-tree-row";
    row.style.setProperty("--files-depth", String(depth));
    row.dataset.path = entry.path;
    row.dataset.kind = entry.kind;
    const button = document.createElement("button");
    button.type = "button";
    button.className = "files-tree-button";
    button.setAttribute("role", "treeitem");
    button.setAttribute("aria-level", String(depth + 1));
    setOpaqueAttribute(button, "title", entry.path);
    const tooLarge = entry.kind === "file" && Number(entry.size) > MAX_FILE_PREVIEW_BYTES;
    if (tooLarge) {
      row.classList.add("files-tree-large");
      button.disabled = true;
      button.setAttribute("aria-disabled", "true");
      localizeAttribute(button, "title", "files.thisFileIsTooLargeToPreview", undefined, t);
    }
    const chevron = document.createElement("span");
    chevron.className = "files-tree-chevron icon-slot";
    const icon = document.createElement("span");
    icon.className = "files-tree-icon icon-slot";
    const name = document.createElement("span");
    name.className = "files-tree-name";
    setOpaqueText(name, entry.name || fileName(entry.path));
    if (entry.searchResult && entry.path.includes("/")) {
      const location = document.createElement("small");
      location.className = "files-tree-path";
      setOpaqueText(location, entry.path.slice(0, entry.path.lastIndexOf("/")));
      setOpaqueAttribute(location, "title", entry.path);
      button.append(name, location);
    }
    if (entry.kind === "directory") {
      const open = state.expanded.has(entry.path);
      setMessageHtml(chevron, codexIcon(open ? "chevronDown" : "chevronRight"));
      setMessageHtml(icon, codexIcon("folderOpen"));
      button.setAttribute("aria-expanded", String(open));
      button.onclick = () => toggleDirectory(entry.path);
    } else {
      setMessageHtml(chevron, codexIcon("file"));
      icon.replaceChildren();
      button.onclick = tooLarge
        ? null
        : () => onOpenFile({ path: entry.path, cwd: state.cwd, gitStatus: state.gitAvailable ? git || {} : null });
    }
    if (!entry.searchResult || !entry.path.includes("/")) button.append(chevron, icon, name);
    else button.prepend(chevron, icon);
    if (tooLarge) {
      const size = document.createElement("small");
      size.className = "files-tree-size";
      localizeText(size, "files.tooLarge", undefined, t);
      button.append(size);
    } else if (entry.kind === "file" && Number.isFinite(entry.size)) {
      const size = document.createElement("small");
      size.className = "files-tree-size";
      setOpaqueText(size, formatBytes(entry.size));
      button.append(size);
    }
    if (git) {
      const badge = document.createElement("small");
      badge.className = `files-tree-git files-tree-git-${git.status.replace(/[^A-Z?]/g, "").toLowerCase() || "changed"}`;
      setOpaqueText(badge, git.status === "??" ? "?" : git.status.trim());
      localizeAttribute(badge, "title", "files.gitStatusStatus", { status: git.status }, t);
      button.append(badge);
    }
    row.append(button);
    if (entry.kind === "directory" && state.expanded.has(entry.path)) {
      const children = state.loaded.get(entry.path);
      if (children) {
        for (const child of children.entries) row.append(renderEntry(child, depth + 1));
        if (children.truncated) {
          const more = document.createElement("div");
          more.className = "files-tree-more";
          more.style.setProperty("--files-depth", String(depth + 1));
          localizeText(more, "files.moreFilesAreHiddenSearchToFindThem", undefined, t);
          row.append(more);
        }
      } else {
        const loading = document.createElement("div");
        loading.className = "files-tree-loading";
        loading.style.setProperty("--files-depth", String(depth + 1));
        localizeText(loading, "files.loading", undefined, t);
        row.append(loading);
      }
    }
    return row;
  }

  function renderTree(result: FileTreeListing) {
    tree.replaceChildren();
    if (!result.entries.length) {
      emptyState("common.noFilesInThisFolder");
      return;
    }
    for (const entry of result.entries) tree.append(renderEntry(entry));
  }

  return { emptyState, renderEntry, renderTree };
}
