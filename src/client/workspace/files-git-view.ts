import { localizeText, setMessageHtml, setOpaqueAttribute, setOpaqueText } from "../i18n/index.js";
import { codexIcon } from "../core/codex-icons.js";
import type { MessageId, Translate } from "../../shared/i18n/messages.js";
import type { FilePreviewReference, ScopedGitFile, WorkspaceGitFile } from "./files-panel-types.js";

type GitCode = "" | "A" | "C" | "D" | "M" | "R" | "U";
type GitSection = "changes" | "unversioned";
type GitTreeBranch = { kind: "directory"; name: string; path: string; children: Map<string, GitTreeNode> };
type GitTreeNode = GitTreeBranch | { kind: "file"; name: string; path: string; entry: ScopedGitFile };

function gitCode(entry: WorkspaceGitFile): GitCode {
  const status = String(entry?.status || "").trim();
  if (!status || status === " ") return "";
  if (status === "??" || status.includes("?")) return "U";
  if (status.includes("U")) return "C";
  if (status.includes("D")) return "D";
  if (status.includes("R")) return "R";
  if (status.includes("A")) return "A";
  return "M";
}

function isUnversioned(entry: WorkspaceGitFile) {
  return String(entry?.status || "") === "??" || (entry?.indexStatus === "?" && entry?.worktreeStatus === "?");
}

function gitLabel(code: GitCode): MessageId {
  return (
    {
      M: "common.modified",
      A: "common.added",
      D: "common.deleted",
      R: "common.renamed",
      C: "common.conflict",
      U: "common.unversioned",
      "": "common.changed",
    } as const
  )[code];
}

function createGitTree(entries: readonly ScopedGitFile[]): GitTreeBranch {
  const root: GitTreeBranch = { kind: "directory", name: "", path: "", children: new Map() };
  for (const entry of entries) {
    const parts = String(entry.path || "")
      .split("/")
      .filter(Boolean);
    let node: GitTreeNode = root;
    let path = "";
    for (const [index, name] of parts.entries()) {
      if (node.kind !== "directory") throw new Error("Cannot list a Git path beneath a file");
      path = path ? `${path}/${name}` : name;
      const child: GitTreeNode =
        node.children.get(name) ??
        (index === parts.length - 1
          ? { kind: "file", name, path, entry }
          : { kind: "directory", name, path, children: new Map() });
      node.children.set(name, child);
      node = child;
    }
  }
  return root;
}

function gitNodeCount(node: GitTreeNode): number {
  if (node.kind === "file") return 1;
  return [...node.children.values()].reduce((total, child) => total + gitNodeCount(child), 0);
}

export function createFilesGitView({
  t,
  tree,
  gitCount,
  state,
  emptyState,
  onOpenFile,
}: {
  t: Translate;
  tree: HTMLElement;
  gitCount: HTMLElement | null;
  state: {
    cwd: string;
    gitAvailable: boolean;
    gitEntries: ScopedGitFile[];
    gitExpanded: Set<string>;
  };
  emptyState(message: MessageId): void;
  onOpenFile(file: FilePreviewReference): void;
}) {
  function updateGitCount() {
    if (!gitCount) return;
    const count = state.gitEntries.length;
    setOpaqueText(gitCount, count ? String(count) : "");
    gitCount.hidden = !count;
  }

  function resetGitExpansion() {
    state.gitExpanded = new Set(["changes", "unversioned"]);
    for (const [sectionKey, entries] of [
      ["changes", state.gitEntries.filter((entry) => !isUnversioned(entry))],
      ["unversioned", state.gitEntries.filter(isUnversioned)],
    ] as const) {
      const root = createGitTree(entries);
      for (const child of root.children.values())
        if (child.kind === "directory") state.gitExpanded.add(`${sectionKey}:${child.path}`);
    }
  }

  function renderGitNode(node: GitTreeNode, sectionKey: GitSection, depth = 0): HTMLElement {
    const row = document.createElement("div");
    row.className = `files-tree-row files-git-row files-git-${node.kind}`;
    const code = node.kind === "file" ? gitCode(node.entry) : "";
    if (code) row.classList.add(`files-git-status-${code.toLowerCase()}`);
    row.style.setProperty("--files-depth", String(depth));
    row.dataset.path = node.path;
    row.dataset.kind = node.kind;
    const button = document.createElement("button");
    button.type = "button";
    button.className = "files-tree-button files-git-button";
    button.setAttribute("role", "treeitem");
    button.setAttribute("aria-level", String(depth + 2));
    setOpaqueAttribute(button, "title", node.path);
    const chevron = document.createElement("span");
    chevron.className = "files-tree-chevron icon-slot";
    const icon = document.createElement("span");
    icon.className = "files-tree-icon icon-slot";
    const name = document.createElement("span");
    name.className = "files-tree-name";
    setOpaqueText(name, node.name);
    if (node.kind === "directory") {
      const key = `${sectionKey}:${node.path}`;
      const open = state.gitExpanded.has(key);
      setMessageHtml(chevron, codexIcon(open ? "chevronDown" : "chevronRight"));
      setMessageHtml(icon, codexIcon("folderOpen"));
      button.setAttribute("aria-expanded", String(open));
      const count = document.createElement("small");
      count.className = "files-git-count";
      setOpaqueText(count, String(gitNodeCount(node)));
      button.append(chevron, icon, name, count);
      button.onclick = () => {
        if (state.gitExpanded.has(key)) state.gitExpanded.delete(key);
        else state.gitExpanded.add(key);
        renderGitTree();
      };
      row.append(button);
      if (open)
        for (const child of [...node.children.values()].sort((a, b) => a.name.localeCompare(b.name)))
          row.append(renderGitNode(child, sectionKey, depth + 1));
      return row;
    }
    setMessageHtml(chevron, codexIcon("file"));
    icon.replaceChildren();
    const location = document.createElement("small");
    location.className = "files-tree-path";
    setOpaqueText(location, node.path.includes("/") ? node.path.slice(0, node.path.lastIndexOf("/")) : "");
    setOpaqueAttribute(location, "title", node.path);
    const badge = document.createElement("small");
    badge.className = `files-tree-git files-tree-git-${code.toLowerCase()}`;
    setOpaqueText(badge, code);
    setOpaqueAttribute(badge, "title", `${t(gitLabel(code))} (${node.entry.status})`);
    button.append(chevron, icon, name);
    if (location.textContent) button.append(location);
    button.append(badge);
    button.onclick = () => onOpenFile({ path: node.path, cwd: state.cwd, gitStatus: node.entry });
    row.append(button);
    return row;
  }

  function renderGitSection(label: MessageId, sectionKey: GitSection, entries: ScopedGitFile[]) {
    const section = document.createElement("section");
    section.className = `files-git-section files-git-section-${sectionKey}`;
    const header = document.createElement("button");
    header.type = "button";
    header.className = "files-git-section-header";
    header.setAttribute("role", "treeitem");
    const open = state.gitExpanded.has(sectionKey);
    header.setAttribute("aria-expanded", String(open));
    const chevron = document.createElement("span");
    chevron.className = "files-tree-chevron icon-slot";
    setMessageHtml(chevron, codexIcon(open ? "chevronDown" : "chevronRight"));
    const title = document.createElement("strong");
    localizeText(title, label, undefined, t);
    const count = document.createElement("small");
    setOpaqueText(count, `${entries.length} ${t(entries.length === 1 ? "common.file" : "common.files2")}`);
    header.append(chevron, title, count);
    header.onclick = () => {
      if (state.gitExpanded.has(sectionKey)) state.gitExpanded.delete(sectionKey);
      else state.gitExpanded.add(sectionKey);
      renderGitTree();
    };
    section.append(header);
    if (open) {
      const treeRoot = createGitTree(entries);
      for (const child of [...treeRoot.children.values()].sort((a, b) => a.name.localeCompare(b.name)))
        section.append(renderGitNode(child, sectionKey));
    }
    return section;
  }

  function renderGitTree() {
    tree.replaceChildren();
    updateGitCount();
    if (!state.gitAvailable) {
      emptyState("common.gitStatusUnavailable");
      return;
    }
    const changes = state.gitEntries.filter((entry) => !isUnversioned(entry));
    const unversioned = state.gitEntries.filter(isUnversioned);
    if (!changes.length && !unversioned.length) {
      emptyState("common.noLocalChanges");
      return;
    }
    if (changes.length) tree.append(renderGitSection("common.changes", "changes", changes));
    if (unversioned.length) tree.append(renderGitSection("common.unversionedFiles", "unversioned", unversioned));
  }

  return { renderGitTree, resetGitExpansion };
}
