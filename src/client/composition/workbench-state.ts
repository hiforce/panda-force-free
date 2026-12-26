import type { ApplicationPorts } from "../application/ports.js";
import type { StateReader } from "../contracts/ownership.js";

export function workbenchSessionScope(state: StateReader<"workbench">) {
  return {
    cwd: () => state.workspaceContext?.cwd || state.config.defaultCwd || "",
    creationProject: () => state.newSessionProjectId || "personal",
    isInSession: () => Boolean(state.active),
  };
}

/** Only mounted session widgets need this snapshot. Never replace a newer live list. */
export function workspaceRecent(transport: ApplicationPorts["transport"], sync: ApplicationPorts["synchronization"]) {
  let pending: Promise<void> | undefined;
  const ready = () => sync.threadListHasFreshData || globalThis.__pandaForceIdentity?.role === "member";
  return {
    ready,
    load() {
      if (ready()) return Promise.resolve();
      return (pending ??= transport
        .rpc("thread/list", { limit: 50, sortKey: "recency_at", sortDirection: "desc" })
        .then(({ data }) => {
          if (!ready()) sync.applyThreadSummaries(data);
        })
        .finally(() => {
          pending = undefined;
        }));
    },
  };
}
