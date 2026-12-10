import { acpTurnIdleTimeout } from "./turn-idle-timeout.js";
import { HarnessPromptError } from "../../../shared/harness/contracts.js";
import { recordOrEmpty as record } from "../../../shared/records.js";
import { AcpQueuedSteering, type AcpQueuedSteeringProtocol, type AcpSteeringPrompt } from "./acp-queued-steering.js";
import { HarnessTransportError, type HarnessStdioTransport } from "./stdio.js";

export type AcpSteeringMode = "extension" | "concurrentPrompt" | "queued" | null;

/** Keeps all ACP steering strategies behind one active-turn lifecycle. */
export class AcpSteering {
  private active = false;
  private started = false;
  private supplementResponse: Promise<Record<string, unknown>> | null = null;
  private readonly queued?: AcpQueuedSteering;

  constructor(
    private readonly transport: Pick<HarnessStdioTransport, "request">,
    private readonly mode: () => AcpSteeringMode,
    private readonly disable: () => void,
    protocol?: AcpQueuedSteeringProtocol,
  ) {
    if (protocol) this.queued = new AcpQueuedSteering(protocol, transport, disable);
  }

  begin(sessionId: string) {
    this.active = true;
    this.started = false;
    if (this.mode() === "queued") this.queued?.begin(sessionId);
  }

  observe(update: Record<string, unknown>) {
    if (!this.active) return;
    if (
      ["agent_thought_chunk", "agent_message_chunk", "tool_call", "tool_call_update"].includes(
        String(update.sessionUpdate),
      )
    )
      this.started = true;
    this.queued?.update(update);
  }

  ready() {
    if (!this.active) return false;
    switch (this.mode()) {
      case "extension":
        return true;
      case "concurrentPrompt":
        return this.started && !this.supplementResponse;
      case "queued":
        return this.started && this.queued?.ready() === true;
      default:
        return false;
    }
  }

  async send(sessionId: string, prompt: AcpSteeringPrompt) {
    if (!this.ready()) throw new HarnessPromptError("busy", false, 409);
    switch (this.mode()) {
      case "queued":
        return this.queued!.send(sessionId, prompt);
      case "concurrentPrompt":
        return this.concurrent(sessionId, prompt);
      case "extension":
        return this.extension(sessionId, prompt);
      default:
        throw new HarnessPromptError("capabilityUnavailable", false, 409);
    }
  }

  callback(method: string, params: Record<string, unknown>) {
    if (this.mode() === "queued" && this.queued?.handles(method)) return this.queued.drain(params);
  }

  permission<T>(work: () => Promise<T>) {
    return this.queued ? this.queued.duringPermission(work) : work();
  }

  stop() {
    this.active = false;
    this.queued?.finish();
  }

  async settle(initial: Record<string, unknown>) {
    this.stop();
    // Concurrent ACP prompts share the original stream through the final response.
    const supplemental = await this.supplementResponse?.catch(() => null);
    return supplemental?.stopReason === "end_turn" ? supplemental : initial;
  }

  async finish() {
    this.stop();
    await this.supplementResponse?.catch(() => {});
    this.supplementResponse = null;
  }

  private async concurrent(sessionId: string, prompt: AcpSteeringPrompt) {
    const response = this.transport
      .request("session/prompt", { sessionId, prompt }, acpTurnIdleTimeout(sessionId))
      .then(record);
    this.supplementResponse = response;
    try {
      const result = await response;
      if (result.stopReason !== "end_turn") throw new HarnessPromptError("deliveryUncertain", true, 409);
    } catch (error) {
      if (error instanceof HarnessTransportError) {
        if (error.nativeCode === -32602) throw new HarnessPromptError("invalidInput", false, 409);
        if (!error.dispatched) throw new HarnessPromptError(error.code, false, 409);
      }
      throw new HarnessPromptError("deliveryUncertain", true, 409);
    }
  }

  private async extension(sessionId: string, prompt: AcpSteeringPrompt) {
    let result: Record<string, unknown>;
    try {
      result = record(
        await this.transport.request(
          "_session/steering",
          { sessionId, prompt, _meta: { steering: { idleBehavior: "promptRequired" } } },
          20000,
        ),
      );
    } catch (error) {
      if (error instanceof HarnessTransportError && error.nativeCode === -32601) {
        this.disable();
        throw new HarnessPromptError("capabilityUnavailable", false, 409);
      }
      if (error instanceof HarnessTransportError && error.nativeCode === -32602)
        throw new HarnessPromptError("invalidInput", false, 409);
      throw new HarnessPromptError("deliveryUncertain", true, 409);
    }
    if (result.outcome === "promptRequired") throw new HarnessPromptError("busy", false, 409);
    if (result.outcome !== "injected") throw new HarnessPromptError("deliveryUncertain", true, 409);
  }
}
