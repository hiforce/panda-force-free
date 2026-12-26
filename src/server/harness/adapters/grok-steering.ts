import { randomUUID } from "node:crypto";
import { HarnessPromptError } from "../../../shared/harness/contracts.js";
import type { HarnessAgentInfo, HarnessNativeSession, HarnessSteering, HarnessSteeringInput } from "../ports.js";
import { HarnessTransportError, type HarnessStdioTransport } from "./stdio.js";
import { acpPrompt, acpRecord as record } from "./acp.js";
const interjectMethod = "_x.ai/interject";
const activeUpdates = new Set(["agent_thought_chunk", "agent_message_chunk", "tool_call", "tool_call_update"]);
type ActiveGrokPrompt = {
  started: boolean;
  interjection?: { id: string; settle(accepted: boolean): void };
};

export class GrokSteering implements HarnessSteering {
  private activePrompt?: ActiveGrokPrompt;
  private interjectSupported?: boolean;
  constructor(
    private readonly transport: Pick<HarnessStdioTransport, "request">,
    private readonly info: () => HarnessAgentInfo,
    private readonly session: () => HarnessNativeSession | null,
    private readonly cancelled: () => boolean,
  ) {}
  ready() {
    return this.interjectSupported === true && this.activePrompt?.started === true && !this.cancelled();
  }
  begin() {
    this.activePrompt = { started: false };
  }
  finish() {
    this.activePrompt?.interjection?.settle(false);
    this.activePrompt = undefined;
  }
  receive(method: string, params: Record<string, unknown>) {
    const interjection = this.activePrompt?.interjection;
    if (method === "_x.ai/session/interjection" && interjection && params.interjectionId === interjection.id)
      interjection.settle(true);
    if (method !== "session/update") return;
    const update = record(params.update),
      kind = update.sessionUpdate;
    if (this.activePrompt && typeof kind === "string" && activeUpdates.has(kind)) this.activePrompt.started = true;
  }
  async discover() {
    if (this.interjectSupported !== undefined) return;
    // Grok does not advertise this extension. Omitting a session ID cannot deliver input.
    try {
      await this.transport.request(interjectMethod, {}, 3000);
      this.interjectSupported = false;
    } catch (error) {
      this.interjectSupported = error instanceof HarnessTransportError && error.nativeCode === -32602;
    }
  }
  async send(session: HarnessNativeSession, input: HarnessSteeringInput) {
    const active = this.activePrompt;
    if (!active || active.interjection || !this.ready() || session.id !== this.session()?.id)
      throw new HarnessPromptError("busy", false, 409);
    // The Grok extension only accepts text and inline images, even when ordinary prompts accept files.
    const content = await acpPrompt(input, { ...this.info().capabilities, fileInput: false }).catch(
      (error: unknown) => {
        throw HarnessPromptError.beforeDispatch(error, 409);
      },
    );
    if (this.activePrompt !== active || active.interjection || !this.ready())
      throw new HarnessPromptError("busy", false, 409);
    const id = randomUUID();
    const receipt = Promise.withResolvers<boolean>();
    active.interjection = { id, settle: receipt.resolve };
    const deadline = setTimeout(() => receipt.resolve(false), 20000);
    try {
      const response = record(
        await this.transport.request(
          interjectMethod,
          { sessionId: session.id, text: input.text, interjectionId: id, ...(content.length > 1 ? { content } : {}) },
          20000,
        ),
      );
      // A queued RPC only confirms the command was submitted. Match the session actor's receipt before recording it.
      if (
        (response.status ?? record(response.result).status) !== "queued" ||
        !(await receipt.promise) ||
        this.activePrompt !== active ||
        this.cancelled()
      )
        throw new HarnessPromptError("deliveryUncertain", true, 409);
    } catch (error) {
      if (error instanceof HarnessTransportError && error.nativeCode === -32601) {
        this.interjectSupported = false;
        throw new HarnessPromptError("capabilityUnavailable", false, 409);
      }
      if (error instanceof HarnessTransportError && error.nativeCode === -32602)
        throw new HarnessPromptError("invalidInput", false, 409);
      if (error instanceof HarnessPromptError) throw error;
      throw new HarnessPromptError("deliveryUncertain", true, 409);
    } finally {
      clearTimeout(deadline);
      active.interjection = undefined;
    }
  }
}
