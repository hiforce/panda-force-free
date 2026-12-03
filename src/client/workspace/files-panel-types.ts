import type { FilePreviewTarget } from "../contracts/file-preview.js";

export interface FileTreeEntry {
  path: string;
  kind: "directory" | "file";
  name?: string;
  size?: number;
  searchResult?: boolean;
}

export interface FileTreeListing {
  path?: string;
  entries: FileTreeEntry[];
  truncated?: boolean;
}

export interface WorkspaceGitFile {
  path: string;
  status: string;
  indexStatus?: string;
  worktreeStatus?: string;
  originalPath?: string | null;
}

export interface GitStatusResult {
  root?: string;
  entries?: WorkspaceGitFile[];
}

export type ScopedGitFile = WorkspaceGitFile & { repoPath: string };

export interface FilePreviewReference extends FilePreviewTarget {
  cwd: string;
  gitStatus: Partial<ScopedGitFile> | null;
}
