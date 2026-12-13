import { resolve } from "node:path";
import { createAutoContinueRecovery } from "../bridge/auto-continue.js";
import { createQueueRecovery } from "../bridge/message-queue.js";
import { readSharedRecoveryState } from "../bridge/shared-input.js";
import { GoalStore, goalNotification } from "../conversation/goal-store.js";
import { createThreadHub } from "../conversation/thread-hub.js";
import { readComposerHistory, readComposerHistoryPage } from "../conversation/composer-history.js";
import type { ReviewRecorder } from "../conversation/thread-hub.js";
import type { InstalledEngine } from "./runtime-contract.js";
import type { CodexConnection } from "./codex-transport.js";
import { createCodexDriver } from "./codex.js";
import { createEngineRegistry } from "./registry.js";
import { createEngineRpc } from "./rpc-compat.js";

/** Installed providers own native history, recovery and extension stores behind runtime ports. */
export function createInstalledEngine({
  id,
  connection,
  defaultCwd,
  home,
  version,
  sessionsRoot,
  reviewDiffs,
  isShuttingDown,
  authorize,
  admit,
  broadcast,
  autoContinueAfterOverload = false,
}: {
  id: string;
  connection: CodexConnection;
  defaultCwd: string;
  home: string;
  version: string;
  sessionsRoot: string;
  reviewDiffs: ReviewRecorder;
  isShuttingDown(): boolean;
  authorize(): void;
  admit?<T>(params: Record<string, unknown>, send: () => Promise<T>): Promise<T>;
  broadcast(data: object): void;
  autoContinueAfterOverload?: boolean;
}): InstalledEngine {
  const registry = createEngineRegistry();
  registry.register(createCodexDriver({ connection, defaultCwd, version, isShuttingDown }));
  const driver = registry.select(id);
  const rpc = createEngineRpc(driver);
  const request = (method: string, params: Record<string, unknown> = {}) => {
    authorize();
    if (
      admit &&
      /^(?:turn\/(?:start|steer)|review\/start|thread\/compact\/start|thread\/queue\/(?:add|start))$/.test(method)
    )
      return admit(params, () => rpc(method, params));
    return rpc(method, params);
  };
  const history = createThreadHub({
    request,
    reviewDiffs,
    sharedMode: connection.mode === "shared",
    defaultSessionsRoot: sessionsRoot,
  });
  driver.subscribe((event) => {
    if (event.kind === "connected" && event.storage?.sessionsRoot) history.setSessionsRoot(event.storage.sessionsRoot);
  });
  const recoveryRequest = (method: string, params: Record<string, unknown> = {}) =>
    connection.mode === "shared" && method === "thread/read"
      ? readSharedRecoveryState(request, params.threadId)
      : request(method, params);
  // Shared engines already own native retries and may have other application clients.
  if (autoContinueAfterOverload && connection.mode !== "isolated")
    console.warn("[PandaForce] Additional continuation is disabled for shared engines; use the native retry policy");
  const recovery = createAutoContinueRecovery(
    recoveryRequest,
    (error) => console.error("[PandaForce] engine/recovery", error instanceof Error ? error.message : undefined),
    { enabled: autoContinueAfterOverload && connection.mode === "isolated" },
  );
  driver.subscribe((event) => {
    if (event.kind === "disconnected") recovery.reset();
  });
  return {
    driver,
    request,
    history: {
      ...history,
      readComposerHistory: (options) => readComposerHistory(resolve(history.sessionsRoot, ".."), options),
      readComposerHistoryPage: (options) => readComposerHistoryPage(resolve(history.sessionsRoot, ".."), options),
    },
    goals: new GoalStore({
      home,
      onChange: (goal) => {
        const payload = goalNotification(goal);
        if (payload) broadcast({ type: "engine/notification", payload });
      },
    }),
    recovery,
    recoverQueue: createQueueRecovery(recoveryRequest, (error) =>
      console.error("[PandaForce] engine/queue-recovery", error instanceof Error ? error.message : undefined),
    ),
  };
}
