import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, realpath, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { errorCode } from "../../shared/errors.js";
import { HarnessError } from "../../shared/harness/contracts.js";

export async function createHarnessWorkspace(root: string, prefix: string, hostSocket = false) {
  let cwd: string;
  if (hostSocket) {
    // Group permissions also bound inherited POSIX ACL entries for the host user.
    const sharedMode = (await stat(root)).mode & 0o070;
    cwd = join(root, prefix + randomUUID());
    await mkdir(cwd, { mode: 0o700 | sharedMode });
  } else cwd = await mkdtemp(join(root, prefix));
  return { cwd, cleanup: () => rm(cwd, { recursive: true, force: true }) };
}

export async function resolveHarnessWorkspaceDirectory(path: string): Promise<string> {
  try {
    if (!(await stat(path)).isDirectory()) throw new HarnessError("workspaceUnavailable", 409);
    return await realpath(path);
  } catch (error) {
    if (["ENOENT", "ENOTDIR", "EACCES", "EPERM"].includes(errorCode(error)))
      throw new HarnessError("workspaceUnavailable", 409);
    throw error;
  }
}

export interface ApplicationWorkspaceOptions {
  scratchRoot: string;
  hostWorkspace?(): ReturnType<typeof createHarnessWorkspace>;
}

export async function openHarnessApplicationWorkspace(
  { scratchRoot, hostWorkspace }: ApplicationWorkspaceOptions,
  usesHostSocket: boolean,
  prefix: "application-" | "catalog-",
) {
  if (usesHostSocket) {
    if (!hostWorkspace) throw new HarnessError("workspaceUnavailable", 409);
    return hostWorkspace();
  }
  await mkdir(scratchRoot, { recursive: true, mode: 0o700 });
  return createHarnessWorkspace(scratchRoot, prefix);
}
