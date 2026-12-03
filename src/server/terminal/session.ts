import { spawn } from "node:child_process";
import { chmodSync, realpathSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { errorMessage } from "../../shared/errors.js";
import { pandaEnvironment } from "../environment.js";
import { inside } from "../security/path-utils.js";
import { terminalEnvironment } from "./protocol.js";

const require = createRequire(import.meta.url);
export { normalizeTerminalResize } from "./protocol.js";

export function resolveTerminalCwd(requested: unknown, allowedRoots: readonly string[], fallback: string) {
  let canonicalFallback;
  try {
    canonicalFallback = realpathSync(resolve(fallback));
  } catch {
    canonicalFallback = resolve(fallback);
  }
  if (typeof requested !== "string" || !requested.trim()) return canonicalFallback;
  try {
    const candidate = realpathSync(resolve(requested));
    if (!statSync(candidate).isDirectory()) return canonicalFallback;
    const roots = allowedRoots.map((root) => realpathSync(resolve(root)));
    return roots.some((root) => inside(candidate, root)) ? candidate : canonicalFallback;
  } catch {
    return canonicalFallback;
  }
}

function ensureNodePtySpawnHelper() {
  if (process.platform === "win32") return;
  const entry = require.resolve("node-pty");
  const packageRoot = resolve(dirname(entry), "..");
  const helper = join(packageRoot, "prebuilds", `${process.platform}-${process.arch}`, "spawn-helper");
  try {
    chmodSync(helper, 0o755);
  } catch {
    /* Source builds use build/Release and already carry executable permissions. */
  }
}

interface TerminalSessionOptions {
  cwd: string;
  cols?: number;
  rows?: number;
  onData(data: string): void;
  onExit(event: { exitCode: number; signal: string | null; error: unknown }): void;
}

export function createTerminalSession({ cwd, cols = 100, rows = 24, onData, onExit }: TerminalSessionOptions) {
  ensureNodePtySpawnHelper();
  const worker = fileURLToPath(new URL("./worker.js", import.meta.url));
  let session;
  let finished = false;
  const finish = (exitCode: number, signal: string | null = null, error: unknown = null) => {
    if (finished) return;
    finished = true;
    if (error) onData(`\r\n[Terminal failed: ${errorMessage(error)}]\r\n`);
    onExit({ exitCode, signal, error });
  };
  try {
    session = spawn(pandaEnvironment().PANDA_FORCE_NODE || "node", [worker, cwd, String(cols), String(rows)], {
      cwd,
      env: terminalEnvironment(),
      stdio: ["pipe", "pipe", "pipe", "ipc"],
    });
  } catch (error) {
    queueMicrotask(() => finish(1, null, error));
    return { pid: undefined, write: () => false, resize: () => false, kill: () => {} };
  }
  session.stdout?.setEncoding("utf8");
  session.stderr?.setEncoding("utf8");
  session.stdout?.on("data", onData);
  session.stderr?.on("data", onData);
  session.on("error", (error) => finish(1, null, error));
  session.on("exit", (exitCode, signal) => finish(exitCode ?? 0, signal));
  return {
    pid: session.pid,
    write: (data: string) => session.stdin?.write(data),
    resize: (nextCols: number, nextRows: number) => session.send?.({ type: "resize", cols: nextCols, rows: nextRows }),
    kill: () => {
      try {
        session.stdin?.end();
      } catch {
        /* Session already exited. */
      }
      try {
        session.kill();
      } catch {
        /* Session already exited. */
      }
    },
  };
}
