import { lstat, realpath, stat } from "node:fs/promises";
import { isAbsolute, resolve } from "node:path";
import { clampLimit, inside } from "../security/path-utils.js";
import { errorMessage } from "../../shared/errors.js";

const MAX_OUTPUT = 4 * 1024 * 1024;
const SENSITIVE = /^(?:\.git(?:\/|$)|\.env(?:\.|$)|node_modules(?:\/|$))/i;

import { execFile } from "node:child_process";
import { promisify } from "node:util";
const execute = promisify(execFile);
async function runGit(root: string, args: readonly string[], { allowFailure = false } = {}) {
  try {
    return (await execute("git", ["-C", root, ...args], { maxBuffer: MAX_OUTPUT, timeout: 15000 })).stdout;
  } catch (error) {
    if (allowFailure && error instanceof Error && "code" in error && error.code === 1 && "stdout" in error)
      return String(error.stdout);
    throw error;
  }
}
async function resolveRepo(cwd: string, allowedRoots: readonly string[]) {
  const workspace = await realpath(resolve(cwd));
  const roots = await Promise.all(allowedRoots.map((root) => realpath(resolve(root)).catch(() => null)));
  if (!roots.some((root) => root && inside(workspace, root)))
    throw new Error("Workspace path is outside allowed roots");
  const root = await realpath((await runGit(workspace, ["rev-parse", "--show-toplevel"])).trim());
  if (!roots.some((candidate) => candidate && inside(root, candidate)))
    throw new Error("Git root is outside allowed roots");
  return { workspace, root };
}
async function safePath(repo: { root: string }, path: unknown, { allowMissing = false } = {}) {
  const value = String(path || "").trim();
  if (!value || value.includes("\0") || isAbsolute(value) || value.length > 8192 || SENSITIVE.test(value))
    throw new Error("Invalid Git path");
  const normalized = value.replaceAll("\\", "/");
  const target = resolve(repo.root, normalized);
  if (!inside(target, repo.root) || normalized.split("/").includes("..")) throw new Error("Invalid Git path");
  try {
    if ((await lstat(target)).isSymbolicLink()) throw new Error("Invalid Git path");
  } catch (error) {
    if (!allowMissing || errorMessage(error) === "Invalid Git path") throw error;
  }
  return normalized;
}

export async function readGitStatus(cwd: string, allowedRoots: readonly string[] = []) {
  const repo = await resolveRepo(cwd, allowedRoots);
  const raw = await runGit(repo.root, ["status", "--porcelain=v1", "-z", "--untracked-files=all"]);
  const records = raw.split("\0").filter(Boolean);
  const entries: { path: string; oldPath?: string; indexStatus: string; worktreeStatus: string; status: string }[] = [];
  for (let i = 0; i < records.length; i += 1) {
    const record = records[i];
    const indexStatus = record[0] || " ";
    const worktreeStatus = record[1] || " ";
    let path = record.slice(3);
    let oldPath: string | undefined;
    if (/^[RC]/.test(indexStatus) || /^[RC]/.test(worktreeStatus)) {
      oldPath = path;
      path = records[++i] || path;
    }
    if (!path || SENSITIVE.test(path)) continue;
    entries.push({
      path,
      oldPath,
      indexStatus,
      worktreeStatus,
      status: `${indexStatus}${worktreeStatus}`.trim() || " ",
    });
  }
  return { root: repo.root, entries };
}

export async function readGitDiff(
  cwd: string,
  path: unknown,
  {
    allowedRoots = [],
    scope = "head",
    commit = "",
  }: {
    allowedRoots?: readonly string[];
    scope?: string;
    commit?: string;
  } = {},
) {
  const repo = await resolveRepo(cwd, allowedRoots);
  const safe = await safePath(repo, path, { allowMissing: true });
  let diff;
  if (scope === "commit") {
    if (!/^[0-9a-f]{7,64}$/i.test(String(commit || ""))) throw new Error("Invalid Git commit");
    diff = await runGit(repo.root, ["show", "--format=", "--no-ext-diff", "--no-renames", commit, "--", safe]);
  } else if (scope === "working") diff = await runGit(repo.root, ["diff", "--no-ext-diff", "--no-renames", "--", safe]);
  else if (scope === "staged")
    diff = await runGit(repo.root, ["diff", "--cached", "--no-ext-diff", "--no-renames", "--", safe]);
  else if (scope === "head")
    diff = await runGit(repo.root, ["diff", "HEAD", "--no-ext-diff", "--no-renames", "--", safe]);
  else throw new Error("Invalid Git diff scope");
  if (!diff && scope !== "staged" && scope !== "commit") {
    const absolute = resolve(repo.root, safe);
    try {
      await stat(absolute);
      diff = await runGit(repo.root, ["diff", "--no-index", "--no-ext-diff", "--", "/dev/null", absolute], {
        allowFailure: true,
      });
    } catch {
      /* deleted files have no synthetic diff */
    }
  }
  return { root: repo.root, path: safe, scope, commit: commit || undefined, diff: diff || "" };
}

export async function readGitHistory(
  cwd: string,
  path: unknown,
  { allowedRoots = [], limit = 50 }: { allowedRoots?: readonly string[]; limit?: number } = {},
) {
  const repo = await resolveRepo(cwd, allowedRoots);
  const safe = await safePath(repo, path, { allowMissing: true });
  const max = clampLimit(limit, { fallback: 50, max: 100 });
  const fields = (
    await runGit(repo.root, ["log", "--follow", `--format=%H%x00%h%x00%an%x00%aI%x00%s%x00`, `-${max}`, "--", safe])
  ).split("\0");
  const items: { hash: string; shortHash: string; author: string; date: string; subject: string }[] = [];
  for (let i = 0; i + 4 < fields.length && items.length < max; i += 5) {
    if (!fields[i]) continue;
    items.push({
      hash: fields[i],
      shortHash: fields[i + 1],
      author: fields[i + 2],
      date: fields[i + 3],
      subject: fields[i + 4],
    });
  }
  return { root: repo.root, path: safe, items };
}
