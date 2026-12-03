import type { StateReader } from "../contracts/ownership.js";

export function workbenchSessionScope(state: StateReader<"workbench">) {
  return {
    cwd: () => state.workspaceContext?.cwd || state.config.defaultCwd || "",
    creationProject: () => state.newSessionProjectId || "personal",
    isInSession: () => Boolean(state.active),
  };
}
