import { HarnessError } from "../../../shared/harness/contracts.js";
import { isRecord } from "../../../shared/records.js";
import type { NativeProcessPlan } from "../../engines/native-process.js";
import { HarnessActivityDeadline, type HarnessIdleRequestTimeout } from "./turn-idle-timeout.js";
import {
  TransportChannel,
  HarnessTransportError,
  MAX_FRAME_BYTES,
  type HarnessRemoteAcpConnection,
  type HarnessNativeConnection,
  type ReplyCompletion,
} from "./transport-channel.js";
export { HarnessTransportError, MAX_FRAME_BYTES, type HarnessRemoteAcpConnection, type HarnessNativeConnection };
/** Resolves a reply against live state immediately before writing it to the transport. */
export class DeferredHarnessReply {
  constructor(
    readonly resolve: () => unknown,
    readonly written?: () => void,
    readonly failed?: () => void,
  ) {}
}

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
  framing?: "jsonrpc" | "unversioned";
  onNotification?(method: string, params: Record<string, unknown>): Promise<void> | void;
  onRequest?(method: string, params: Record<string, unknown>): Promise<unknown>;
  onDisconnect?(error: HarnessTransportError): void;
}
export type HarnessStdioOptions = NativeProcessPlan & TransportEvents;
interface Pending {
  method: string;
  resolve(value: unknown): void;
  reject(error: unknown): void;
  timer: HarnessActivityDeadline | null;
  activity?: HarnessIdleRequestTimeout["activity"];
  dispatched: boolean;
}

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

/** Bounded bidirectional JSON-RPC; inbound request IDs never collide with outbound response pairing. */
export class HarnessStdioTransport {
  private closing: Promise<void> | null = null;
  private readonly channel: TransportChannel;
  private sequence = 0;
  private pending = new Map<number, Pending>();
  private notifications: Promise<void> = Promise.resolve();
  private notificationBytes = 0;
  private notificationFailure: HarnessTransportError | null = null;
  private starting: Promise<void> | null = null;
  private failure: HarnessTransportError | null = null;
  constructor(private readonly options: (HarnessNativeConnection | HarnessRemoteAcpConnection) & TransportEvents) {
    this.channel = new TransportChannel(
      options,
      (line) => this.receiveMessage(line),
      (error) => this.fail(error),
      () => !!this.closing || !!this.failure,
    );
  }
  start() {
    if (this.starting) return this.starting;
    if (this.closing) return Promise.reject(new HarnessTransportError("unavailable", false));
    return (this.starting = this.channel.start());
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
        (this.options.framing === "unversioned" ? parsed.jsonrpc !== undefined : parsed.jsonrpc !== "2.0")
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
        if (this.notificationBytes > MAX_FRAME_BYTES / 4) this.channel.pause();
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
            if (this.notificationBytes < MAX_FRAME_BYTES / 8) this.channel.resume();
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
    if (this.failure || this.closing) throw this.failure ?? new HarnessTransportError("unavailable", false);
    this.channel.write(
      JSON.stringify(this.options.framing === "unversioned" ? frame : { jsonrpc: "2.0", ...frame }),
      completion,
    );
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
    this.channel.disconnect();
    try {
      this.options.onDisconnect?.(error);
    } finally {
      this.channel.interrupt();
    }
  }
  close() {
    return (this.closing ??= Promise.resolve().then(async () => {
      for (const item of this.pending.values()) {
        item.timer?.dispose();
        item.reject(new HarnessTransportError("deliveryUncertain", item.dispatched));
      }
      this.pending.clear();
      await this.channel.close();
      await this.notifications;
    }));
  }
}
