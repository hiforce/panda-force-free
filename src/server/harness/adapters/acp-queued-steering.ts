import { HarnessPromptError } from "../../../shared/harness/contracts.js";
import { DeferredHarnessReply, HarnessTransportError, MAX_FRAME_BYTES, type HarnessStdioTransport } from "./stdio.js";

/** A negotiated pull-based ACP extension; the engine, rather than a second prompt, owns the turn. */
export interface AcpQueuedSteeringProtocol {
  supports(agent: Record<string, unknown>): boolean;
  signalMethod: string;
  drainMethod: string;
  accepts(content: AcpSteeringPrompt): boolean;
  matchesDrain(sessionId: string, params: Record<string, unknown>): boolean;
  reply(content?: AcpSteeringPrompt): Record<string, unknown>;
}

export type AcpSteeringPrompt = Array<Record<string, unknown>>;
interface Pending {
  content: AcpSteeringPrompt;
  claimed: boolean;
  resolve(): void;
  reject(error: HarnessPromptError): void;
  timer: ReturnType<typeof setTimeout>;
}

const waitMs = 20000;

/** One turn-scoped delivery slot. A signal is not a receipt; only a drained reply is. */
export class AcpQueuedSteering {
  private sessionId: string | null = null;
  private pending: Pending | null = null;
  private readonly tools = new Set<string>();
  private permissions = 0;

  constructor(
    private readonly protocol: AcpQueuedSteeringProtocol,
    private readonly transport: Pick<HarnessStdioTransport, "request">,
    private readonly disable: () => void,
  ) {}

  begin(sessionId: string) {
    this.finish();
    this.sessionId = sessionId;
  }

  ready() {
    return this.sessionId !== null && !this.pending;
  }

  update(update: Record<string, unknown>) {
    if (!this.sessionId || !["tool_call", "tool_call_update"].includes(String(update.sessionUpdate))) return;
    if (typeof update.toolCallId !== "string") return;
    if (["completed", "failed"].includes(String(update.status))) this.tools.delete(update.toolCallId);
    else if (update.sessionUpdate === "tool_call" || ["pending", "in_progress"].includes(String(update.status)))
      this.tools.add(update.toolCallId);
  }

  async duringPermission<T>(work: () => Promise<T>): Promise<T> {
    this.permissions++;
    try {
      return await work();
    } finally {
      this.permissions = Math.max(0, this.permissions - 1);
    }
  }

  async send(sessionId: string, content: AcpSteeringPrompt) {
    if (!this.ready() || sessionId !== this.sessionId) throw new HarnessPromptError("busy", false, 409);
    if (!this.protocol.accepts(content)) throw new HarnessPromptError("capabilityUnavailable", false, 409);
    // Leave room for the native JSON-RPC envelope; reject oversized input before handing any content to the CLI.
    if (Buffer.byteLength(JSON.stringify(this.protocol.reply(content))) > MAX_FRAME_BYTES - 1024)
      throw new HarnessPromptError("invalidInput", false, 413);
    const receipt = new Promise<void>((resolve, reject) => {
      const pending: Pending = {
        content,
        claimed: false,
        resolve,
        reject,
        timer: setTimeout(() => this.reject(pending, "busy"), waitMs),
      };
      this.pending = pending;
      // During an observed tool call, wait for the native safe boundary rather than asking the native runtime to interrupt tools.
      if (!this.tools.size && !this.permissions) {
        void this.transport.request(this.protocol.signalMethod, { sessionId }, waitMs).catch((error: unknown) => {
          if (this.pending !== pending || pending.claimed) return;
          if (error instanceof HarnessTransportError && error.nativeCode === -32601) {
            this.disable();
            this.reject(pending, "capabilityUnavailable");
          } else this.reject(pending, "busy");
        });
      }
    });
    return receipt;
  }

  handles(method: string) {
    return method === this.protocol.drainMethod;
  }

  drain(params: Record<string, unknown>) {
    // Check at transport write time, not when the callback first arrives: cancellation may win the race.
    const sessionId = this.sessionId;
    const candidate = this.pending;
    let delivery: Pending | null = null;
    return new DeferredHarnessReply(
      () => {
        if (
          !sessionId ||
          this.sessionId !== sessionId ||
          !candidate ||
          candidate.claimed ||
          this.pending !== candidate ||
          !this.protocol.matchesDrain(sessionId, params)
        )
          return this.protocol.reply();
        candidate.claimed = true;
        delivery = candidate;
        return this.protocol.reply(delivery.content);
      },
      () => {
        if (!delivery || this.pending !== delivery) return;
        this.clear(delivery);
        delivery.resolve();
      },
      () => {
        if (!delivery || this.pending !== delivery) return;
        this.clear(delivery);
        delivery.reject(new HarnessPromptError("deliveryUncertain", true, 409));
      },
    );
  }

  finish() {
    this.sessionId = null;
    this.tools.clear();
    if (this.pending) this.reject(this.pending, "busy");
  }

  private clear(pending: Pending) {
    clearTimeout(pending.timer);
    this.pending = null;
  }

  private reject(pending: Pending, code: "busy" | "capabilityUnavailable") {
    if (this.pending !== pending) return;
    this.clear(pending);
    // A signal contains no content; an in-progress native drain write, however, may already have delivered it.
    pending.reject(new HarnessPromptError(pending.claimed ? "deliveryUncertain" : code, pending.claimed, 409));
  }
}
