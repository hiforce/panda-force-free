import { lstat, readdir, realpath, stat } from "node:fs/promises";
import { basename, isAbsolute, relative, resolve, sep } from "node:path";
import { clampLimit, inside } from "../security/path-utils.js";

const skippedDirectories = new Set([
  ".git",
  ".hg",
  ".svn",
  "node_modules",
  "dist",
  "build",
  "coverage",
  ".cache",
  ".turbo",
  "vendor",
]);

async function resolveWorkspaceDirectory(cwd: string, path: unknown, allowedRoots: readonly string[]) {
  const workspace = await realpath(resolve(cwd));
  const roots = (await Promise.all(allowedRoots.map((root) => realpath(root).catch(() => null)))).filter(
    (root) => root !== null,
  );
  if (!roots.some((root) => inside(workspace, root))) throw new Error("Workspace path is outside allowed roots");
  const input = String(path || "").trim();
  if (input.includes("\0") || isAbsolute(input) || input.length > 8192) throw new Error("Invalid workspace path");
  const directory = resolve(workspace, input || ".");
  if (!inside(directory, workspace)) throw new Error("Workspace path is outside the project");
  const canonical = await realpath(directory);
  if (
    !inside(canonical, workspace) ||
    !(await stat(canonical)).isDirectory() ||
    (await lstat(directory)).isSymbolicLink()
  )
    throw new Error("Workspace directory not found");
  return { workspace, directory: canonical, relativePath: relative(workspace, canonical).split(sep).join("/") };
}

export async function listWorkspaceEntries(
  cwd: string,
  path = "",
  { allowedRoots = [], limit = 200 }: { allowedRoots?: readonly string[]; limit?: unknown } = {},
) {
  const resolved = await resolveWorkspaceDirectory(cwd, path, allowedRoots);
  const entries: { name: string; path: string; kind: "directory" | "file"; size?: number }[] = [];
  for (const entry of await readdir(resolved.directory, { withFileTypes: true })) {
    if (entry.name.startsWith(".")) continue;
    const fullPath = resolve(resolved.directory, entry.name);
    if (entry.isSymbolicLink()) continue;
    if (entry.isDirectory() && skippedDirectories.has(entry.name)) continue;
    if (!entry.isDirectory() && !entry.isFile()) continue;
    const relativePath = relative(resolved.workspace, fullPath).split(sep).join("/");
    let size;
    if (entry.isFile()) {
      try {
        size = (await stat(fullPath)).size;
      } catch {
        continue;
      }
    }
    entries.push({
      name: basename(fullPath),
      path: relativePath,
      kind: entry.isDirectory() ? "directory" : "file",
      ...(size == null ? {} : { size }),
    });
  }
  const max = clampLimit(limit, { fallback: 200, max: 200 });
  entries.sort(
    (a, b) =>
      Number(b.kind === "directory") - Number(a.kind === "directory") ||
      a.name.localeCompare(b.name, undefined, { sensitivity: "base" }),
  );
  return {
    cwd: resolved.workspace,
    path: resolved.relativePath,
    entries: entries.slice(0, max),
    truncated: entries.length > max,
  };
}
