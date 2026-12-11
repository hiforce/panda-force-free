import { spawn } from "node:child_process";
import { connect, type Socket } from "node:net";
import { StringDecoder } from "node:string_decoder";
import type { WebSocket } from "ws";
import { HarnessError, type HarnessErrorCode } from "../../../shared/harness/contracts.js";
import { isRecord } from "../../../shared/records.js";
import { HarnessActivityDeadline, type HarnessIdleRequestTimeout } from "./turn-idle-timeout.js";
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
/** Resolves a reply against live state immediately before writing it to the transport. */
export class DeferredHarnessReply {
  constructor(
    readonly resolve: () => unknown,
    readonly written?: () => void,
    readonly failed?: () => void,
  ) {}
}

type ReplyCompletion = (error?: Error | null) => void;

/** Server-initiated requests reconcile deferred replies with actual transport writes. */
async function dispatchHarnessReply(
  id: string | number,
  request: () => Promise<unknown> | undefined,
  write: (frame: object, completion?: ReplyCompletion) => void,
  active: () => boolean,
  fail: () => void,
) {
  if (!active()) return;
  let deferred: DeferredHarnessReply | undefined;
  try {
    const pending = request();
    if (!pending) throw new HarnessError("capabilityUnavailable");
    const reply = await pending;
    if (reply instanceof DeferredHarnessReply) deferred = reply;
    write(
      { id, result: (deferred ? deferred.resolve() : reply) ?? null },
      deferred && (deferred.written || deferred.failed)
        ? (error) => {
            if (error) {
              deferred?.failed?.();
              fail();
            } else deferred?.written?.();
          }
        : undefined,
    );
  } catch (error) {
    deferred?.failed?.();
    if (active()) {
      try {
        write({
          id,
          error: {
            code: error instanceof HarnessError && error.code === "capabilityUnavailable" ? -32601 : -32603,
            message: "Client request unavailable",
          },
        });
      } catch {
        fail();
      }
    }
  }
}

interface TransportEvents {
  protocol?: "jsonrpc" | "zcode";
  onNotification?(method: string, params: Record<string, unknown>): Promise<void> | void;
  onRequest?(method: string, params: Record<string, unknown>): Promise<unknown>;
  onDisconnect?(error: HarnessTransportError): void;
}
export type HarnessStdioOptions = NativeProcessPlan & TransportEvents;
export interface HarnessRemoteAcpConnection {
  cwd: string;
  remoteWorkspace: string;
  remoteEndpoint: URL;
  apiKey: string;
  certificateAuthority?: string;
}
export type HarnessNativeConnection = NativeProcessPlan | { socketPath: string; cwd: string };
interface Pending {
  method: string;
  resolve(value: unknown): void;
  reject(error: unknown): void;
  timer: HarnessActivityDeadline | null;
  activity?: HarnessIdleRequestTimeout["activity"];
  dispatched: boolean;
}
export const MAX_FRAME_BYTES = 4 * 1024 * 1024;
function decodeRemoteError(value: unknown, dispatched: boolean, method: string) {
  const code = isRecord(value) ? value.code : undefined;
  return new HarnessTransportError(
    code === -32000
      ? "authentication"
      : code === -32601
        ? "capabilityUnavailable"
        : code === -32002
          ? "notFound"
          : code === -32602
            ? "invalidProtocol"
            : "unavailable",
    dispatched,
    method,
    typeof code === "number" ? code : undefined,
  );
}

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

/** Bounded bidirectional JSON-RPC; inbound request IDs never collide with outbound response pairing. */
export class HarnessStdioTransport {
  private local: OwnedProcessLifecycle | null = null;
  private closing: Promise<void> | null = null;
  private socket: Socket | null = null;
  private remote: WebSocket | null = null;
  private sequence = 0;
  private pending = new Map<number, Pending>();
  private readonly lines = new HarnessLineDecoder(
    (line) => this.receiveMessage(line),
    () => !!this.failure || !!this.closing,
    () => this.fail(new HarnessTransportError("invalidProtocol", true)),
  );
  private notifications: Promise<void> = Promise.resolve();
  private notificationBytes = 0;
  private notificationFailure: HarnessTransportError | null = null;
  private starting: Promise<void> | null = null;
  private failure: HarnessTransportError | null = null;
  constructor(private readonly options: (HarnessNativeConnection | HarnessRemoteAcpConnection) & TransportEvents) {}
  start(): Promise<void> {
    if (this.starting) return this.starting;
    if (this.closing) return Promise.reject(new HarnessTransportError("unavailable", false));
    if ("remoteEndpoint" in this.options) return (this.starting = this.startRemote(this.options));
    if ("socketPath" in this.options) return (this.starting = this.startSocket(this.options.socketPath));
    let relay: string | undefined;
    try {
      relay = nativeProcessLaunchSocket();
    } catch {
      return Promise.reject(new HarnessTransportError("unavailable", false));
    }
    if (relay) return (this.starting = this.startSocket(relay, this.options));
    const { command, args, cwd, env } = this.options;
    this.starting = new Promise<void>((resolve, reject) => {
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
    return this.starting;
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
  private receiveMessage(message: string) {
    if (this.failure || this.closing) return;
    const size = Buffer.byteLength(message);
    let frame: Record<string, unknown>;
    try {
      if (size > MAX_FRAME_BYTES) throw Error();
      const parsed: unknown = JSON.parse(message);
      if (
        !isRecord(parsed) ||
        (this.options.protocol === "zcode" ? parsed.jsonrpc !== undefined : parsed.jsonrpc !== "2.0")
      )
        throw Error();
      frame = parsed;
    } catch {
      this.fail(new HarnessTransportError("invalidProtocol", true));
      return;
    }
    if (typeof frame.method === "string") {
      const params = isRecord(frame.params) ? frame.params : {};
      if (frame.id !== undefined) {
        if (typeof frame.id !== "string" && typeof frame.id !== "number") {
          this.fail(new HarnessTransportError("invalidProtocol", true));
          return;
        }
        const { id, method } = frame;
        this.noteActivity(method, params);
        void this.notifications.then(() => this.reply(id, method, params));
      } else {
        this.noteActivity(frame.method, params);
        this.notificationBytes += size;
        if (this.notificationBytes > MAX_FRAME_BYTES) {
          this.fail(new HarnessTransportError("invalidProtocol", true));
          return;
        }
        if (this.notificationBytes > MAX_FRAME_BYTES / 4)
          (this.remote ?? this.socket ?? this.local?.child.stdout)?.pause();
        this.notifications = this.notifications
          .then(async () => {
            if (!this.closing) await this.options.onNotification?.(frame.method as string, params);
          })
          .catch(() => {
            this.notificationFailure = new HarnessTransportError("unavailable", true);
            this.fail(this.notificationFailure);
          })
          .finally(() => {
            this.notificationBytes -= size;
            if (this.notificationBytes < MAX_FRAME_BYTES / 8)
              (this.remote ?? this.socket ?? this.local?.child.stdout)?.resume();
          });
      }
    } else if (typeof frame.id === "number") {
      const pending = this.pending.get(frame.id);
      if (!pending) return;
      this.pending.delete(frame.id);
      pending.timer?.dispose();
      void this.notifications.then(() => {
        if (this.notificationFailure) pending.reject(this.notificationFailure);
        else if (frame.error !== undefined)
          pending.reject(decodeRemoteError(frame.error, pending.dispatched, pending.method));
        else pending.resolve(frame.result ?? {});
      });
    }
  }
  private reply(id: string | number, method: string, params: Record<string, unknown>) {
    return dispatchHarnessReply(
      id,
      () => this.options.onRequest?.(method, params),
      (frame, completion) => this.write(frame, completion),
      () => !this.closing && !this.failure,
      () => this.fail(new HarnessTransportError("deliveryUncertain", true)),
    );
  }
  private write(frame: object, completion?: ReplyCompletion) {
    const writer = this.remote ?? this.socket ?? this.local?.child.stdin;
    if (!writer || this.failure || this.closing) throw this.failure ?? new HarnessTransportError("unavailable", false);
    const bytes =
      JSON.stringify(this.options.protocol === "zcode" ? frame : { jsonrpc: "2.0", ...frame }) +
      (this.remote ? "" : "\n");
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
  async request(
    method: string,
    params: Record<string, unknown> = {},
    timeout: number | HarnessIdleRequestTimeout | null = 30000,
  ): Promise<unknown> {
    await this.start();
    if (this.failure || this.closing) throw this.failure ?? new HarnessTransportError("unavailable", false);
    const id = ++this.sequence;
    return new Promise((resolve, reject) => {
      const item: Pending = {
        method,
        resolve,
        reject,
        dispatched: false,
        timer: null,
      };
      if (timeout !== null) {
        const idle = typeof timeout === "object" ? timeout : null;
        item.activity = idle?.activity;
        item.timer = new HarnessActivityDeadline(
          () => {
            if (idle) {
              // All concurrent prompt requests on this owned transport must settle together.
              this.fail(new HarnessTransportError("timeout", item.dispatched, method));
            } else {
              this.pending.delete(id);
              reject(new HarnessTransportError("timeout", item.dispatched));
            }
          },
          typeof timeout === "number" ? timeout : timeout.idleMs,
        );
      }
      this.pending.set(id, item);
      try {
        this.write({ id, method, params });
        item.dispatched = true;
      } catch (error) {
        this.pending.delete(id);
        item.timer?.dispose();
        reject(error);
      }
    });
  }
  noteActivity(method: string, params: Record<string, unknown>) {
    for (const item of this.pending.values()) {
      if (item.activity?.(method, params)) item.timer?.touch();
    }
  }
  async notify(method: string, params: Record<string, unknown>) {
    await this.start();
    this.write({ method, params });
  }
  private fail(error: HarnessTransportError) {
    if (this.failure || this.closing) return;
    this.failure = error;
    for (const item of this.pending.values()) {
      item.timer?.dispose();
      item.reject(new HarnessTransportError(error.code, item.dispatched));
    }
    this.pending.clear();
    this.remote?.terminate();
    this.socket?.destroy();
    try {
      this.options.onDisconnect?.(error);
    } finally {
      this.local?.interrupt();
    }
  }
  close() {
    return (this.closing ??= Promise.resolve().then(async () => {
      for (const item of this.pending.values()) {
        item.timer?.dispose();
        item.reject(new HarnessTransportError("deliveryUncertain", item.dispatched));
      }
      this.pending.clear();
      this.remote?.terminate();
      this.remote = null;
      this.socket?.destroy();
      this.socket = null;
      await this.local?.closeInput();
      await this.notifications;
      this.local = null;
    }));
  }
}
