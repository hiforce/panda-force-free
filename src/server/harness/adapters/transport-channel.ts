import { spawn } from "node:child_process";
import { connect, type Socket } from "node:net";
import { StringDecoder } from "node:string_decoder";
import type { WebSocket } from "ws";
import { HarnessError, type HarnessErrorCode } from "../../../shared/harness/contracts.js";

import { SharedWebSocket } from "../../engines/shared-websocket.js";
import { OwnedProcessLifecycle } from "../../processes/lifecycle.js";
import {
  nativeProcessLaunchSocket,
  openNativeProcessSocket,
  type NativeProcessPlan,
} from "../../engines/native-process.js";

export class HarnessTransportError extends HarnessError {
  constructor(
    code: HarnessErrorCode,
    readonly dispatched: boolean,
    readonly method?: string,
    readonly nativeCode?: number,
  ) {
    super(code, 503);
  }
}
export interface HarnessRemoteAcpConnection {
  cwd: string;
  remoteWorkspace: string;
  remoteEndpoint: URL;
  apiKey: string;
  certificateAuthority?: string;
}
export type HarnessNativeConnection = NativeProcessPlan | { socketPath: string; cwd: string };
export const MAX_FRAME_BYTES = 4 * 1024 * 1024;
export type ReplyCompletion = (error?: Error | null) => void;
/** Owns incremental UTF-8 and newline framing for process/socket transports. */
class HarnessLineDecoder {
  private buffer = "";
  private readonly decoder = new StringDecoder("utf8");
  constructor(
    private readonly frame: (line: string) => void,
    private readonly stopped: () => boolean,
    private readonly overflow: () => void,
  ) {}
  consume(data: Buffer) {
    const chunk = this.decoder.write(data);
    if (this.stopped()) return;
    this.buffer += chunk;
    while (true) {
      const end = this.buffer.indexOf("\n");
      if (end < 0) {
        if (Buffer.byteLength(this.buffer) > MAX_FRAME_BYTES) this.overflow();
        return;
      }
      const line = this.buffer.slice(0, end);
      this.buffer = this.buffer.slice(end + 1);
      if (line.trim()) this.frame(line);
      if (this.stopped()) return;
    }
  }
}

export class TransportChannel {
  private local: OwnedProcessLifecycle | null = null;

  private socket: Socket | null = null;
  private remote: WebSocket | null = null;
  private readonly lines = new HarnessLineDecoder(
    (line) => this.receiveMessage(line),
    () => this.stopped(),
    () => this.fail(new HarnessTransportError("invalidProtocol", true)),
  );

  constructor(
    private readonly options: HarnessNativeConnection | HarnessRemoteAcpConnection,
    private readonly receiveMessage: (message: string) => void,
    private readonly fail: (error: HarnessTransportError) => void,
    private readonly stopped: () => boolean,
  ) {}
  start(): Promise<void> {
    if ("remoteEndpoint" in this.options) return this.startRemote(this.options);
    if ("socketPath" in this.options) return this.startSocket(this.options.socketPath);
    let relay: string | undefined;
    try {
      relay = nativeProcessLaunchSocket();
    } catch {
      return Promise.reject(new HarnessTransportError("unavailable", false));
    }
    if (relay) return this.startSocket(relay, this.options);
    const { command, args, cwd, env } = this.options;
    return new Promise<void>((resolve, reject) => {
      const child = spawn(command, [...args], {
        cwd,
        env,
        stdio: ["pipe", "pipe", "pipe"],
        shell: false,
        detached: process.platform !== "win32",
      });
      this.local = new OwnedProcessLifecycle(child);
      child.once("spawn", resolve);
      child.once("error", () => {
        const e = new HarnessTransportError("unavailable", false);
        reject(e);
        this.fail(e);
      });
      child.once("exit", () => this.fail(new HarnessTransportError("deliveryUncertain", true)));
      child.stdout.on("data", (data: Buffer) => this.lines.consume(data));
      // Drain stderr without putting native diagnostics or credentials on the protocol/UI channel.
      child.stderr.on("data", () => {});
      child.stdin.on("error", () => this.fail(new HarnessTransportError("deliveryUncertain", true)));
    });
  }
  private startRemote({ remoteEndpoint, apiKey, certificateAuthority }: HarnessRemoteAcpConnection) {
    return new Promise<void>((resolve, reject) => {
      if (
        remoteEndpoint.protocol !== "wss:" ||
        remoteEndpoint.username ||
        remoteEndpoint.password ||
        remoteEndpoint.search ||
        remoteEndpoint.hash ||
        !/^[\x21-\x7e]{1,4096}$/.test(apiKey)
      )
        return reject(new HarnessTransportError("invalidInput", false));
      let socket: WebSocket;
      try {
        socket = new SharedWebSocket(remoteEndpoint, {
          headers: { Authorization: "Bearer " + apiKey },
          followRedirects: false,
          handshakeTimeout: 10000,
          maxPayload: MAX_FRAME_BYTES,
          perMessageDeflate: false,
          rejectUnauthorized: true,
          ...(certificateAuthority ? { ca: certificateAuthority } : {}),
        });
      } catch {
        return reject(new HarnessTransportError("unavailable", false));
      }
      this.remote = socket;
      let opened = false;
      const disconnect = (code: HarnessErrorCode) => {
        const failure = new HarnessTransportError(code, opened);
        reject(failure);
        this.fail(failure);
      };
      socket.once("open", () => {
        opened = true;
        resolve();
      });
      socket.once("unexpected-response", (request, response) => {
        disconnect(response.statusCode === 401 || response.statusCode === 403 ? "authentication" : "unavailable");
        response.destroy();
        request.destroy();
      });
      socket.on("error", () => disconnect(opened ? "deliveryUncertain" : "unavailable"));
      socket.once("close", () => disconnect(opened ? "deliveryUncertain" : "unavailable"));
      socket.on("message", (data, binary) => {
        if (binary) return;
        if (!Buffer.isBuffer(data)) return disconnect("invalidProtocol");
        this.receiveMessage(data.toString("utf8"));
      });
    });
  }
  private startSocket(path: string, launch?: NativeProcessPlan) {
    return new Promise<void>((resolve, reject) => {
      const consume = (data: Buffer) => this.lines.consume(data);
      const socket = launch ? openNativeProcessSocket(path, launch, resolve, consume) : connect(path);
      this.socket = socket;
      const unavailable = new HarnessTransportError("unavailable", false);
      if (!launch) {
        socket.once("connect", resolve);
        socket.on("data", consume);
      }
      socket.on("error", () => {
        reject(unavailable);
        this.fail(new HarnessTransportError("deliveryUncertain", true));
      });
      socket.once("close", () => {
        reject(unavailable);
        this.fail(new HarnessTransportError("deliveryUncertain", true));
      });
    });
  }
  write(serialized: string, completion?: ReplyCompletion) {
    const writer = this.remote ?? this.socket ?? this.local?.child.stdin;
    if (!writer) throw new HarnessTransportError("unavailable", false);
    const bytes = serialized + (this.remote ? "" : "\n");
    if (Buffer.byteLength(bytes) > MAX_FRAME_BYTES) throw new HarnessTransportError("invalidInput", false);
    if (this.remote) {
      this.remote.send(bytes, (error) => {
        if (error) this.fail(new HarnessTransportError("deliveryUncertain", true));
        completion?.(error);
      });
      return;
    }
    (this.socket ?? this.local?.child.stdin)!.write(bytes, completion);
  }

  pause() {
    (this.remote ?? this.socket ?? this.local?.child.stdout)?.pause();
  }
  resume() {
    (this.remote ?? this.socket ?? this.local?.child.stdout)?.resume();
  }
  disconnect() {
    this.remote?.terminate();
    this.socket?.destroy();
  }
  interrupt() {
    this.local?.interrupt();
  }
  async close() {
    this.disconnect();
    this.remote = null;
    this.socket = null;
    await this.local?.closeInput();
    this.local = null;
  }
}
