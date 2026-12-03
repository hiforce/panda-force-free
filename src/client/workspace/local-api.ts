import type { WorkspaceContext } from "../../shared/engine/types.js";
import { requestJson } from "../core/http-json.js";

export function readWorkspaceContext(path: string) {
  return requestJson<WorkspaceContext>(`/api/workspace/context?cwd=${encodeURIComponent(path)}`, { cache: "no-store" });
}

interface FileSearchItem {
  path: string;
  kind: "file" | "folder";
}
export function searchLocalFiles(cwd: string, query: string) {
  return requestJson<{ items: FileSearchItem[] }>("/api/files/search", {
    cache: "no-store",
    query: new URLSearchParams({ cwd, query }),
  });
}

interface FolderListing {
  path: string;
  parent: string | null;
  folders: { path: string; name: string }[];
}
export function readWorkspaceFolders(path: string) {
  return requestJson<FolderListing>(`/api/folders?path=${encodeURIComponent(path)}`);
}
