// @ts-check

import { execFile } from "node:child_process";
import { realpath, stat } from "node:fs/promises";
import { basename, resolve } from "node:path";
import { homedir } from "node:os";
import { promisify } from "node:util";
import { inside } from "../security/path-utils.js";

const git = promisify(execFile);
/** @param {string} input @param {string[]} [allowedRoots] */
export async function readWorkspaceContext(input, allowedRoots = [homedir()]) {
  const home = homedir();
  const cwd = input === "~" ? home : input.startsWith("~/") ? resolve(home, input.slice(2)) : resolve(input);
  const roots = allowedRoots.map((root) => resolve(root));
  if (!roots.some((root) => inside(cwd, root))) throw new Error("outside allowed roots");
  const actual = await realpath(cwd).catch(() => null);
  if (!actual) throw new Error("Directory not found");
  const canonical = await Promise.all(roots.map((root) => realpath(root).catch(() => null)));
  if (!canonical.some((root) => root && inside(actual, root))) throw new Error("outside allowed roots");
  if (!(await stat(actual)).isDirectory()) throw new Error("Directory not found");
  const now = Date.now();
  let hit = branches.get(actual);
  if (!hit || hit.until <= now) {
    if (branches.size >= 256) branches.delete(branches.keys().next().value || "");
    hit = { until: now + 3000, read: readBranch(actual) };
    branches.set(actual, hit);
  }
  const branch = await hit.read;
  return { cwd, project: basename(cwd) || cwd, environment: "Local", branch };
}

/** @type {Map<string,{until:number,read:Promise<string>}>} */
const branches = new Map();
/** @param {string} actual */
async function readBranch(actual) {
  let branch = "No branch";
  try {
    const { stdout } = await git("git", ["branch", "--show-current"], {
      cwd: actual,
      encoding: "utf8",
      timeout: 2000,
      maxBuffer: 16384,
    });
    if (stdout.trim()) branch = stdout.trim();
  } catch {
    /* Non-git workspaces use the native empty-state label. */
  }
  return branch;
}
