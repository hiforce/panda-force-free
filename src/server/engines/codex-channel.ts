import { spawn } from "node:child_process";
import { StringDecoder } from "node:string_decoder";
import type { RawData } from "ws";
import { OwnedProcessLifecycle, signalProcessGroup } from "../processes/lifecycle.js";
import { openNativeProcessSocket, type NativeProcessPlan } from "./native-process.js";
import { SharedWebSocket, sendSharedMessage } from "./shared-websocket.js";

const HEARTBEAT_INTERVAL_MS = 20000;

export interface CodexChannelClosure {
  code: number | null;
  signal: string | null;
  reason?: Buffer;
  error?: Error;
}
export interface CodexChannelEvents {
  ready(): void;
  receive(value: unknown): void;
  closed(closure: CodexChannelClosure): void;
}
export interface CodexChannel {
  readonly kind: "shared" | "relay" | "child";
  send(message: object): void;
  terminate(signal?: NodeJS.Signals): void;
}

export function codexDisconnectedError(closeCode: number | null = null) {
  if (closeCode === 1009)
    return Object.assign(new Error("Codex response exceeded the connection message limit; refresh the conversation"), {
      code: "codex_response_too_large",
    });
  return Object.assign(new Error("Codex app-server disconnected"), { code: "codex_disconnected" });
}

export function openSharedCodexChannel(path: string | undefined, events: CodexChannelEvents): CodexChannel {
  const socket = new SharedWebSocket(`ws+unix://${path}:/`, {
    handshakeTimeout: 10000,
    maxPayload: 128 * 1024 * 1024,
  });
  let heartbeat: ReturnType<typeof setInterval> | undefined;
  let lastResponse = Date.now();
  socket.on("open", () => {
    heartbeat = setInterval(() => {
      if (socket.readyState !== SharedWebSocket.OPEN) return;
      if (Date.now() - lastResponse > HEARTBEAT_INTERVAL_MS * 3) {
        console.warn("[panda-force] shared app-server heartbeat timed out; reconnecting");
        socket.terminate();
      } else socket.ping();
    }, HEARTBEAT_INTERVAL_MS);
    heartbeat.unref();
    events.ready();
  });
  socket.on("message", (raw: RawData) => {
    lastResponse = Date.now();
    try {
      events.receive(JSON.parse(String(raw)));
    } catch (error) {
      console.error("[panda-force] invalid shared app-server message:", error);
    }
  });
  socket.on("pong", () => {
    lastResponse = Date.now();
  });
  socket.on("error", (error: Error) => console.error("[panda-force] shared app-server:", error.message));
  socket.on("close", (code: number, reason: Buffer) => {
    if (heartbeat) clearInterval(heartbeat);
    events.closed({ code, signal: null, reason });
  });
  return {
    kind: "shared",
    send(message) {
      if (socket.readyState !== SharedWebSocket.OPEN) throw new Error("Codex app-server is connecting");
      sendSharedMessage(socket, message);
    },
    // The shared process belongs to all clients. Only detach this transport.
    terminate: () => socket.terminate(),
  };
}

function readCodexLines(receive: CodexChannelEvents["receive"]) {
  let buffer = "";
  return (chunk: string) => {
    buffer += chunk;
    for (;;) {
      const newline = buffer.indexOf("\n");
      if (newline < 0) return;
      const line = buffer.slice(0, newline).trim();
      buffer = buffer.slice(newline + 1);
      if (!line) continue;
      try {
        receive(JSON.parse(line));
      } catch (error) {
        console.error("[panda-force] invalid app-server JSON:", line, error);
      }
    }
  };
}

function openRelayedCodexChannel(relay: string, plan: NativeProcessPlan, events: CodexChannelEvents): CodexChannel {
  const decoder = new StringDecoder("utf8");
  const receive = readCodexLines(events.receive);
  let ready = false;
  const socket = openNativeProcessSocket(
    relay,
    plan,
    () => {
      ready = true;
      events.ready();
    },
    (data) => receive(decoder.write(data)),
  );
  socket.on("error", () => socket.destroy());
  socket.once("close", () => events.closed({ code: null, signal: null }));
  return {
    kind: "relay",
    send(message) {
      if (!ready) throw new Error("Codex app-server is connecting");
      socket.write(JSON.stringify(message) + "\n");
    },
    terminate: () => socket.destroy(),
  };
}

export function openIsolatedCodexChannel(
  relay: string | undefined,
  plan: NativeProcessPlan,
  events: CodexChannelEvents,
): CodexChannel {
  if (relay) return openRelayedCodexChannel(relay, plan, events);
  const child = spawn(plan.command, plan.args, {
    cwd: plan.cwd,
    env: plan.env,
    stdio: ["pipe", "pipe", "pipe"],
    detached: process.platform !== "win32",
  });
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", readCodexLines(events.receive));
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (data) => console.error("[codex app-server]", String(data).trimEnd()));
  const lifecycle = new OwnedProcessLifecycle(child);
  let exited = false;
  child.stdin.on("error", (error) => {
    if (!exited) console.error("[panda-force] isolated app-server stdin:", error.message);
  });
  child.on("error", (error) => events.closed({ code: null, signal: null, error }));
  child.once("exit", (code, signal) => {
    // The leader may exit before stdout drains or while a descendant still holds its pipe.
    exited = true;
    void lifecycle.closeInput().then(() => events.closed({ code, signal }));
  });
  return {
    kind: "child",
    send(message) {
      if (exited || child.stdin.destroyed || child.stdin.writableEnded) throw codexDisconnectedError();
      child.stdin.write(JSON.stringify(message) + "\n");
    },
    terminate(signal = "SIGTERM") {
      if (!exited && !signalProcessGroup(child, signal)) child.kill(signal);
    },
  };
}
