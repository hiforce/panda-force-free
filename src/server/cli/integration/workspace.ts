import { createHash } from "node:crypto";
import { realpath } from "node:fs/promises";
import { isAbsolute, relative } from "node:path";
import { CliError, cliId, cliText } from "../../../shared/cli/contracts.js";
import { CREATIVE_ASSET_LIMITS } from "../../../shared/creative/assets.js";
import { listWorkspaceEntries } from "../../workspace/entries.js";
import { canonicalRoots, inside } from "../../security/path-utils.js";
import { DocumentError } from "../../documents/errors.js";
import { readSourceBytes } from "../../documents/ingestion/files.js";
import { resolveLocalFile } from "../../workspace/files.js";
import type { CliApplicationHandler, CliContentCommands } from "../commands.js";

const textBytes = 128 * 1024;

function workspacePath(value: unknown, allowRoot = false) {
  if (allowRoot && (value === undefined || value === "")) return "";
  const path = cliText(value, 4096);
  if (isAbsolute(path) || /[:%\\]/.test(path) || path.split("/").some((part) => !part || part.startsWith(".")))
    throw new CliError("invalidInput");
  return path;
}
function workspaceFailure(error: unknown): never {
  if (error instanceof CliError || error instanceof DocumentError) throw error;
  const code = (error as NodeJS.ErrnoException).code;
  if (code === "EACCES" || code === "EPERM") throw new CliError("forbidden", 403);
  throw new CliError("notFound", 404);
}
function sourceDigest(value: unknown) {
  const digest = cliText(value, 64);
  if (!/^[a-f0-9]{64}$/.test(digest)) throw new CliError("invalidInput");
  return digest;
}

export function cliWorkspaceCommands(options: {
  authorize(owner: string, project: string): Promise<void>;
  workspace(project: string): Promise<string>;
  roots: string[];
}) {
  async function authorize(owner: string, project: string, signal: AbortSignal) {
    if (project === "personal") throw new CliError("invalidInput");
    await options.authorize(owner, project);
    signal.throwIfAborted();
    return options.workspace(project);
  }
  async function read(
    owner: string,
    project: string,
    path: string,
    expected: unknown,
    max: number,
    signal: AbortSignal,
  ) {
    const workspace = await authorize(owner, project, signal);
    try {
      const file = resolveLocalFile(path, { cwd: workspace, allowedRoots: [workspace] });
      const root = await realpath(workspace);
      if (relative(root, file.path) !== path) throw new CliError("notFound", 404);
      if (!canonicalRoots(options.roots).some((allowed) => inside(root, allowed))) throw new CliError("forbidden", 403);
      const bytes = await readSourceBytes(root, path, max, true);
      const sha256 = createHash("sha256").update(bytes).digest("hex");
      if (expected !== undefined && expected !== sha256) throw new CliError("conflict", 409);
      if ((await authorize(owner, project, signal)) !== workspace) throw new CliError("conflict", 409);
      return { bytes, sha256 };
    } catch (error) {
      workspaceFailure(error);
    }
  }
  const scoped =
    (
      run: (owner: string, project: string, args: Record<string, unknown>, signal: AbortSignal) => Promise<unknown>,
    ): CliApplicationHandler =>
    async ({ owner }, args, signal) =>
      run(owner, cliId(args.project), args, signal);
  return {
    application: {
      "workspace.files.list": scoped(async (owner, project, args, signal) => {
        const workspace = await authorize(owner, project, signal);
        const path = workspacePath(args.path, true);
        try {
          const result = await listWorkspaceEntries(workspace, path, { allowedRoots: options.roots });
          if (result.path !== path) throw new CliError("notFound", 404);
          await authorize(owner, project, signal);
          return { path, entries: result.entries, truncated: result.truncated };
        } catch (error) {
          workspaceFailure(error);
        }
      }),
      "workspace.files.read": scoped(async (owner, project, args, signal) => {
        const path = workspacePath(args.path);
        const expected = args.sha256 === undefined ? undefined : sourceDigest(args.sha256);
        if (args.format !== undefined && args.format !== "text" && args.format !== "metadata")
          throw new CliError("invalidInput");
        const { bytes, sha256 } = await read(
          owner,
          project,
          path,
          expected,
          args.format === "metadata" ? CREATIVE_ASSET_LIMITS.sourceBytes : textBytes,
          signal,
        );
        if (args.format === "metadata") return { path, bytes: bytes.length, sha256 };
        let text;
        try {
          text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
        } catch {
          throw new CliError("invalidInput");
        }
        if (text.includes("\0")) throw new CliError("invalidInput");
        return { path, text, bytes: bytes.length, sha256 };
      }),
    } satisfies NonNullable<CliContentCommands["application"]>,
    download(owner: string, project: string, path: unknown, digest: unknown, signal: AbortSignal) {
      return read(owner, project, workspacePath(path), sourceDigest(digest), CREATIVE_ASSET_LIMITS.sourceBytes, signal);
    },
  };
}
