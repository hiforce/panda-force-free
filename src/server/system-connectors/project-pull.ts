import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ConnectorError } from "./errors.js";
import { withGitCredential } from "./git-adapter.js";
import { gitTarget, type GitEndpointPolicy } from "./git-settings.js";
import type { ResolvedConnectorConnection } from "./ports.js";
const run = promisify(execFile);
const safe = [
  "-c",
  "core.hooksPath=/dev/null",
  "-c",
  "core.fsmonitor=false",
  "-c",
  "credential.helper=",
  "-c",
  "http.followRedirects=false",
  "-c",
  "submodule.recurse=false",
  "-c",
  "gc.auto=0",
];
async function local(path: string, args: string[], signal?: AbortSignal) {
  const env = {
    PATH: process.env.PATH,
    HOME: "/nonexistent",
    LC_ALL: "C",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_ALLOW_PROTOCOL: "file",
    GIT_TERMINAL_PROMPT: "0",
  };
  return (
    await run("git", [...safe, ...args], { cwd: path, env, signal, timeout: 60000, maxBuffer: 1024 * 1024 })
  ).stdout.trim();
}
export async function currentBranch(path: string) {
  return local(path, ["symbolic-ref", "--quiet", "--short", "HEAD"]).catch(() => undefined);
}
async function clean(path: string, signal: AbortSignal) {
  if (await local(path, ["status", "--porcelain", "--untracked-files=normal"], signal))
    throw new ConnectorError("dirtyTree");
  const branch = await currentBranch(path);
  if (!branch || branch.startsWith("-")) throw new ConnectorError("branchConflict");
  return { branch, head: await local(path, ["rev-parse", "HEAD"], signal) };
}
/** Fetch in a private bare repository so no application credentials reach checkout-local Git configuration. */
export async function pullCheckout(
  path: string,
  repository: string,
  connection: ResolvedConnectorConnection,
  policy: GitEndpointPolicy,
  signal: AbortSignal,
  revalidate: () => Promise<void>,
) {
  const before = await clean(path, signal);
  const stage = await mkdtemp(join(tmpdir(), "panda-pull-"));
  try {
    await local(stage, ["init", "--bare"], signal);
    await withGitCredential(
      policy,
      gitTarget(connection.configuration.settings, repository),
      connection.credentials,
      async (invocation) => {
        await run(
          "git",
          [
            ...safe,
            "fetch",
            "--no-tags",
            "--no-recurse-submodules",
            "--",
            invocation.repository,
            "refs/heads/" + before.branch + ":refs/heads/incoming",
          ],
          { cwd: stage, env: invocation.env, signal, timeout: 1200000 },
        ).catch(() => {
          throw new ConnectorError("verificationFailed");
        });
      },
    );
    await revalidate();
    const incoming = await local(stage, ["rev-parse", "refs/heads/incoming"], signal);
    await local(
      path,
      [
        "fetch",
        "--no-tags",
        "--no-recurse-submodules",
        "--",
        stage,
        "refs/heads/incoming:refs/remotes/origin/" + before.branch,
      ],
      signal,
    );
    await revalidate();
    const after = await clean(path, signal);
    if (before.head !== after.head || before.branch !== after.branch) throw new ConnectorError("conflict");
    await local(path, ["merge", "--ff-only", "--no-autostash", "--no-overwrite-ignore", incoming], signal).catch(() => {
      throw new ConnectorError("branchConflict");
    });
  } finally {
    await rm(stage, { recursive: true, force: true });
  }
}
