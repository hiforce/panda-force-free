import { errorCode, errorMessage } from "../../shared/errors.js";
import { nativeEnvelope } from "../protocol/native.js";
import {
  codexDisconnectedError,
  openIsolatedCodexChannel,
  openSharedCodexChannel,
  type CodexChannel,
  type CodexChannelEvents,
} from "./codex-channel.js";
import { nativeProcessLaunchSocket } from "./native-process.js";
import type { CodexTransport, CodexTransportOptions } from "./codex-transport.js";

export type { CodexConnection } from "./codex-transport.js";

const REQUEST_TIMEOUT_MS = 30000;
const RESTART_DELAY_MS = 1000;
const READ_METHODS = new Set([
  "model/list",
  "permissionProfile/list",
  "modelProvider/capabilities/read",
  "account/read",
  "account/rateLimits/read",
  "thread/list",
  "thread/loaded/list",
  "thread/read",
  "thread/items/list",
  "thread/turns/list",
  "thread/queue/list",
  "thread/goal/get",
]);

/**
 * Owns the Codex app-server transport: the spawned stdio child (isolated
 * mode) or the shared unix-socket WebSocket, JSON-RPC request/response
 * pairing with timeouts, the initialize handshake, and reconnect-on-exit.
 * Everything PandaForce-specific happens in the injected callbacks.
 */
export function createCodexBridge({
  connection,
  defaultCwd,
  processEnvironment,
  processArguments,
  clientInfo,
  isShuttingDown,
  onMessage,
  onConnected,
  onDisconnected,
}: CodexTransportOptions): CodexTransport {
  const relay = connection.mode === "shared" ? undefined : nativeProcessLaunchSocket();
  let seq = 1;
  let active: { generation: symbol; channel: CodexChannel } | null = null;
  let connected = false;
  let restartTimer: ReturnType<typeof setTimeout> | null = null;
  const readyWaiters = new Set<{ resolve: () => void; reject: (error: Error) => void }>();
  const pending = new Map<number, { resolve: (value: unknown) => void; reject: (error: Error) => void }>();

  function start() {
    if (isShuttingDown() || active) return;
    if (restartTimer) clearTimeout(restartTimer);
    restartTimer = null;
    const generation = Symbol();
    const ownsChannel = () => active?.generation === generation;
    const events: CodexChannelEvents = {
      ready() {
        const channel = active?.channel;
        if (!channel || !ownsChannel()) return;
        void initialize(generation).catch((error) => {
          if (!ownsChannel()) return;
          if (channel.kind === "shared")
            console.error("[panda-force] shared app-server initialize failed:", error.message);
          if (channel.kind === "child") console.error("[panda-force] initialize failed", error);
          channel.terminate();
        });
      },
      receive(message) {
        if (ownsChannel()) handleMessage(message);
      },
      closed({ code, signal, reason, error }) {
        if (!ownsChannel()) return;
        active = null;
        if (reason && !isShuttingDown())
          console.warn(
            `[panda-force] shared app-server disconnected: code=${code}, reason=${String(reason).slice(0, 160) || "none"}, pending=${pending.size}`,
          );
        if (error) for (const waiter of readyWaiters) waiter.reject(error);
        handleDisconnect(code, signal);
      },
    };
    const channel =
      connection.mode === "shared"
        ? openSharedCodexChannel(connection.socketPath, events)
        : openIsolatedCodexChannel(
            relay,
            {
              command: "codex",
              args: ["app-server", "--stdio", ...(processArguments ?? [])],
              cwd: defaultCwd,
              env: processEnvironment ?? process.env,
            },
            events,
          );
    active = { generation, channel };
    if (channel.kind === "child") events.ready();
  }

  function handleDisconnect(code: number | null, signal: string | null) {
    connected = false;
    for (const item of pending.values()) item.reject(codexDisconnectedError(code));
    pending.clear();
    onDisconnected(code, signal);
    if (!isShuttingDown()) {
      if (restartTimer) clearTimeout(restartTimer);
      restartTimer = setTimeout(start, RESTART_DELAY_MS);
    }
  }

  function terminate(signal: NodeJS.Signals = "SIGTERM") {
    active?.channel.terminate(signal);
  }

  function sendRaw(message: object) {
    if (isShuttingDown()) throw new Error("PandaForce is shutting down");
    start();
    active!.channel.send(message);
  }

  function requestOnce(method: string, params: Record<string, unknown>, timeoutMs: number) {
    const id = seq++;
    return new Promise<unknown>((resolvePromise, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`Codex request timed out: ${method}`));
      }, timeoutMs);
      pending.set(id, {
        resolve: (value) => {
          clearTimeout(timer);
          resolvePromise(value);
        },
        reject: (error) => {
          clearTimeout(timer);
          reject(error);
        },
      });
      try {
        sendRaw({ id, method, params });
      } catch (error) {
        const item = pending.get(id);
        pending.delete(id);
        item?.reject(error as Error);
      }
    });
  }

  function waitUntilReady(timeoutMs: number) {
    if (connected) return Promise.resolve();
    if (isShuttingDown()) return Promise.reject(new Error("PandaForce is shutting down"));
    return new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        readyWaiters.delete(waiter);
        reject(new Error("Codex app-server connection timed out"));
      }, timeoutMs);
      const waiter = {
        resolve: () => {
          clearTimeout(timer);
          readyWaiters.delete(waiter);
          resolve();
        },
        reject: (error: Error) => {
          clearTimeout(timer);
          readyWaiters.delete(waiter);
          reject(error);
        },
      };
      readyWaiters.add(waiter);
      try {
        start();
      } catch (error) {
        waiter.reject(error as Error);
      }
    });
  }

  async function request(method: string, params: Record<string, unknown> = {}) {
    const deadline = Date.now() + REQUEST_TIMEOUT_MS;
    const remaining = () => Math.max(1, deadline - Date.now());
    for (let attempt = 0; ; attempt++) {
      await waitUntilReady(remaining());
      try {
        return await requestOnce(method, params, remaining());
      } catch (error) {
        // Queries can recover once after a lost connection. An input may have
        // already reached Codex, so never replay a turn or another mutation.
        if (
          attempt ||
          connection.mode !== "shared" ||
          errorCode(error) !== "codex_disconnected" ||
          !READ_METHODS.has(method) ||
          (method === "account/read" && params.refreshToken) ||
          Date.now() >= deadline
        )
          throw error;
      }
    }
  }

  async function initialize(generation: symbol) {
    const result = await requestOnce(
      "initialize",
      {
        clientInfo,
        capabilities: { experimentalApi: true },
      },
      REQUEST_TIMEOUT_MS,
    );
    if (active?.generation !== generation) return;
    sendRaw({ method: "initialized", params: {} });
    connected = true;
    for (const waiter of readyWaiters) waiter.resolve();
    onConnected(result);
  }

  function handleMessage(input: unknown) {
    const message = nativeEnvelope(input);
    if (message.id !== undefined && ("result" in message || "error" in message)) {
      const item = pending.get(Number(message.id));
      if (item) {
        pending.delete(Number(message.id));
        if (message.error) item.reject(new Error(errorMessage(message.error, JSON.stringify(message.error))));
        else item.resolve(message.result);
        return;
      }
    }
    onMessage(message);
  }

  return {
    start,
    terminate,
    sendRaw,
    request,
    get connected() {
      return connected;
    },
    /** True once the transport has released its child and sockets. */
    fullyStopped: () => active === null,
    cancelRestart() {
      if (restartTimer) clearTimeout(restartTimer);
      restartTimer = null;
    },
    rejectPending(error: Error) {
      for (const item of pending.values()) item.reject(error);
      pending.clear();
      for (const waiter of readyWaiters) waiter.reject(error);
    },
  };
}
