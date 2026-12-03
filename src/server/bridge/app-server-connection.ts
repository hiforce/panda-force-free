import { statSync } from "node:fs";
import { join, resolve } from "node:path";
import { pandaEnvironment } from "../environment.js";
import { errorCode } from "../../shared/errors.js";

type AppServerConnection = { mode: "isolated" } | { mode: "shared"; socketPath: string };

export function resolveAppServerConnection(source: NodeJS.ProcessEnv, home: string): AppServerConnection {
  const env = pandaEnvironment(source);
  const mode = env.PANDA_FORCE_APP_SERVER_MODE || env.PANDA_FORCE_DEFAULT_APP_SERVER_MODE || "auto";
  if (!["auto", "shared", "isolated"].includes(mode)) {
    throw new Error("PANDA_FORCE_APP_SERVER_MODE must be auto, shared, or isolated");
  }
  if (mode === "isolated") return { mode: "isolated" };
  const socketPath = resolve(
    env.PANDA_FORCE_APP_SERVER_SOCKET ||
      join(env.CODEX_HOME || join(home, ".codex"), "app-server-control", "app-server-control.sock"),
  );
  let available = false;
  try {
    available = statSync(socketPath).isSocket();
  } catch (error) {
    if (!["ENOENT", "ENOTDIR"].includes(errorCode(error))) throw error;
  }
  if (available) return { mode: "shared", socketPath };
  if (mode === "shared" || env.PANDA_FORCE_APP_SERVER_SOCKET) {
    throw new Error(
      "Codex app-server socket is unavailable. Start the SSH Codex daemon with codex app-server daemon start, and check CODEX_HOME / PANDA_FORCE_APP_SERVER_SOCKET",
    );
  }
  return { mode: "isolated" };
}
