import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { lstat, realpath, readFile, writeFile, rename, rm } from "node:fs/promises";
import { isAbsolute, join, resolve } from "node:path";
import { promisify } from "node:util";
import { ConnectorError } from "./errors.js";
import { parseGitEndpoint } from "./git-settings.js";

const run = promisify(execFile);
const includeName = "panda-connector.conf";
const marker = "# PandaForce managed Git workspace ";
const configLimit = 256 * 1024;
interface GitWorkspaceConfig {
  directory: string;
  config: string;
  include: string;
  included: boolean;
}
export interface GitWorkspace extends GitWorkspaceConfig {
  repository: string;
}
async function gitConfig(file: string, args: string[], optional = false) {
  try {
    const { stdout } = await run("git", ["config", "--file", file, "--no-includes", ...args], {
      cwd: "/",
      env: { PATH: process.env.PATH, LC_ALL: "C", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" },
      timeout: 5000,
      maxBuffer: configLimit,
    });
    return stdout;
  } catch (error) {
    if (optional && error && typeof error === "object" && "code" in error && error.code === 1) return "";
    throw new ConnectorError("workspaceUnavailable");
  }
}
function nulRecords(raw: string) {
  return raw.split("\0").filter(Boolean);
}
async function checkedConfig(config: string) {
  const info = await lstat(config).catch(() => null);
  if (!info?.isFile() || info.nlink !== 1 || info.size > configLimit || (await realpath(config)) !== config)
    throw new ConnectorError("workspaceUnavailable");
}
export async function inspectGitWorkspaceConfig(
  path: unknown,
  allows: (path: string) => boolean,
): Promise<GitWorkspaceConfig> {
  if (typeof path !== "string" || path.length > 2048 || !isAbsolute(path) || /[\p{Cc}\p{Cf}\p{Cs}]/u.test(path))
    throw new ConnectorError("invalidInput");
  const directory = resolve(path);
  if (!allows(directory)) throw new ConnectorError("forbidden");
  const canonical = await realpath(directory).catch(() => undefined);
  if (canonical !== directory || !(await lstat(directory)).isDirectory())
    throw new ConnectorError("workspaceUnavailable");
  // Only ordinary, local, top-level checkouts; .git pointers, linked worktrees and symlinks
  // cannot silently extend the workspace's file-access scope.
  const gitDir = join(directory, ".git");
  if (!(await lstat(gitDir).catch(() => null))?.isDirectory() || (await realpath(gitDir)) !== gitDir)
    throw new ConnectorError("workspaceUnavailable");
  const config = join(gitDir, "config"),
    include = join(gitDir, includeName);
  await checkedConfig(config);
  const includes = nulRecords(await gitConfig(config, ["--null", "--get-all", "include.path"], true));
  if (includes.filter((value) => value === includeName).length > 1) throw new ConnectorError("conflict");
  return { directory, config, include, included: includes.includes(includeName) };
}
export async function inspectGitWorkspace(path: unknown, allows: (path: string) => boolean): Promise<GitWorkspace> {
  const workspace = await inspectGitWorkspaceConfig(path, allows);
  const { config } = workspace;
  const records = nulRecords(
    await gitConfig(config, ["--null", "--get-regexp", "^remote\\..*\\.(url|pushurl)$"], true),
  );
  const urls = records.map((record) => {
    const split = record.indexOf("\n");
    return { key: record.slice(0, split), value: record.slice(split + 1) };
  });
  const origins = urls.filter(({ key }) => key === "remote.origin.url");
  if (
    origins.length !== 1 ||
    urls.some(
      ({ key, value }) => !["remote.origin.url", "remote.origin.pushurl"].includes(key) || value !== origins[0]?.value,
    )
  )
    throw new ConnectorError("workspaceOriginMismatch");
  const repository = origins[0]!.value;
  parseGitEndpoint(repository);
  return { ...workspace, repository };
}

export async function managedInclude(workspace: GitWorkspaceConfig, id: string) {
  const info = await lstat(workspace.include).catch(() => null);
  if (!info) return false;
  if (
    !info.isFile() ||
    info.nlink !== 1 ||
    info.size > configLimit ||
    (await realpath(workspace.include)) !== workspace.include
  )
    throw new ConnectorError("conflict");
  const contents = await readFile(workspace.include, "utf8");
  if (!contents.startsWith(marker + id + "\n")) throw new ConnectorError("conflict");
  return true;
}
export async function installGitWorkspaceConfig(
  workspace: GitWorkspace,
  id: string,
  entries: ReadonlyArray<readonly [string, string]>,
) {
  const managed = await managedInclude(workspace, id);
  if (workspace.included && !managed) throw new ConnectorError("conflict");
  const temporary = workspace.include + "." + randomUUID();
  try {
    await writeFile(temporary, marker + id + "\n", { flag: "wx", mode: 0o600 });
    for (const [name, value] of entries) await gitConfig(temporary, ["--add", name, value]);
    await checkedConfig(workspace.config);
    await rename(temporary, workspace.include);
    if (!workspace.included) {
      try {
        await gitConfig(workspace.config, ["--add", "include.path", includeName]);
      } catch (error) {
        await rm(workspace.include, { force: true });
        throw error;
      }
    }
  } finally {
    await rm(temporary, { force: true });
  }
}
export async function uninstallGitWorkspaceConfig(workspace: GitWorkspaceConfig, id: string) {
  const managed = await managedInclude(workspace, id);
  if (!managed && workspace.included) throw new ConnectorError("conflict");
  if (workspace.included)
    await gitConfig(workspace.config, ["--unset-all", "include.path", "^panda-connector\\.conf$"]);
  if (managed) await rm(workspace.include, { force: true });
}
