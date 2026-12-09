import { HarnessError, HarnessPromptError } from "../../../shared/harness/contracts.js";
import { addTokenCounts, tokenUsage } from "../../../shared/engine/usage.js";
import type { TokenCount } from "../../../shared/engine/types.js";
import type {
  HarnessAgent,
  HarnessNativeSession,
  HarnessOpenOptions,
  HarnessPrompt,
  HarnessSteering,
  HarnessSteeringInput,
} from "../ports.js";
import { AcpTurnEvents, acpPrompt, acpRecord as record, acpText as text, type AcpEmit } from "./acp.js";
import { activeToolPermission } from "./active-tool-permission.js";
import { HarnessStdioTransport, HarnessTransportError } from "./stdio.js";
import { AcpSessionSetup, type AcpLaunchOptions, type AcpSessionOptions } from "./acp-session-setup.js";

export type { AcpLaunchOptions } from "./acp-session-setup.js";

function acpReportedUsage(value: unknown): TokenCount | undefined {
  const reported = record(value);
  return tokenUsage({
    total: {
      inputTokens: reported.inputTokens,
      outputTokens: reported.outputTokens,
      totalTokens: reported.totalTokens,
      cachedInputTokens: reported.cachedReadTokens,
      cacheWriteInputTokens: reported.cachedWriteTokens,
      reasoningOutputTokens: reported.thoughtTokens,
    },
  })?.total;
}

/** Owns ACP turn dispatch, steering and the active approval lifetime. */
export class AcpSessionAgent implements HarnessAgent {
  private readonly transport: HarnessStdioTransport;
  private readonly events: AcpTurnEvents;
  private readonly setup: AcpSessionSetup;
  private emit: AcpEmit | null = null;
  private promptEpoch = 0;
  private closing = false;
  private cancelled = false;
  private promptDispatched = false;
  private promptStarted = false;
  private turnUsage: { total?: TokenCount } | null = null;
  private supplementResponse: Promise<Record<string, unknown>> | null = null;
  readonly steering: HarnessSteering = {
    ready: () =>
      this.promptDispatched &&
      !this.cancelled &&
      !this.closing &&
      (this.setup.steeringMode === "extension" ||
        (this.setup.steeringMode === "concurrentPrompt" && this.promptStarted && !this.supplementResponse)),
    send: (session, input) => this.steer(session, input),
  };
  constructor(
    launch: AcpLaunchOptions,
    private readonly settings: AcpSessionOptions,
  ) {
    if ("remoteEndpoint" in launch && (settings.applicationTransport === "http" || settings.application?.nativeOutput))
      throw new HarnessError("capabilityUnavailable", 409);
    this.events = new AcpTurnEvents(settings.visibleThoughts === true);
    this.transport = new HarnessStdioTransport({
      ...("command" in launch ? { ...launch, args: settings.args } : launch),
      onNotification: (method, params) => this.notification(method, params),
      onRequest: (method, params) => this.request(method, params),
    });
    this.setup = new AcpSessionSetup(this.transport, launch, settings);
  }

  initialize() {
    return this.setup.initialize();
  }

  create(cwd: string, options?: HarnessOpenOptions) {
    return this.setup.open(cwd, undefined, options);
  }

  load(id: string, cwd: string, options?: HarnessOpenOptions) {
    return this.setup.open(cwd, id, options);
  }

  private async notification(method: string, params: Record<string, unknown>) {
    if (method !== "session/update" || !this.setup.current || params.sessionId !== this.setup.current.id) return;
    const update = record(params.update);
    if (!this.setup.apply(update) && this.emit) {
      if (this.turnUsage && this.settings.reportedUsageFromUpdate) {
        const usage = acpReportedUsage(this.settings.reportedUsageFromUpdate(update));
        if (usage) this.turnUsage.total = addTokenCounts(this.turnUsage.total, usage);
      }
      if (
        this.setup.steeringMode === "concurrentPrompt" &&
        this.promptDispatched &&
        !this.promptStarted &&
        ["agent_thought_chunk", "agent_message_chunk", "tool_call", "tool_call_update"].includes(
          text(update.sessionUpdate),
        )
      )
        this.promptStarted = true;
      await this.events.update(update, this.emit);
    }
  }

  async prompt(session: HarnessNativeSession, input: HarnessPrompt, emit: AcpEmit) {
    if (this.emit || this.setup.current?.id !== session.id) throw new HarnessPromptError("busy", false, 409);
    if (input.continuation) this.cancelled = false;
    this.promptEpoch++;
    this.emit = emit;
    let thoughtStatus: "complete" | "error" = "error";
    try {
      let prompt: Awaited<ReturnType<typeof acpPrompt>>;
      try {
        await this.setup.prepareModel(input);
        prompt = await acpPrompt(input, this.setup.capabilities);
        if (input.beforeDispatch) await input.beforeDispatch();
      } catch (error) {
        throw new HarnessPromptError(
          error instanceof HarnessError ? error.code : "unavailable",
          false,
          error instanceof HarnessError ? error.status : 503,
        );
      }
      if (this.cancelled) return { stopReason: "cancelled" as const };
      this.turnUsage = {};
      this.promptDispatched = true;
      const initial = record(
        await this.transport.request("session/prompt", { sessionId: session.id, prompt }, 30 * 60 * 1000),
      );
      this.promptDispatched = false;
      // Concurrent prompts share the notification stream. Keep it open through the final response.
      const supplemental = await this.supplementResponse?.catch(() => null);
      const result = supplemental?.stopReason === "end_turn" ? supplemental : initial;
      if (result.stopReason === "cancelled") return { stopReason: "cancelled" as const };
      if (result.stopReason !== "end_turn") throw new HarnessError("deliveryUncertain", 409);
      // A terminal turn total takes precedence; notification counters are the fallback, never an additional total.
      const usage = acpReportedUsage(result.usage) ?? this.turnUsage.total;
      thoughtStatus = "complete";
      return { stopReason: "complete" as const, usage };
    } catch (error) {
      if (error instanceof Error && "nativeCode" in error && error.nativeCode === -32800)
        return { stopReason: "cancelled" as const };
      throw error;
    } finally {
      this.promptDispatched = false;
      await this.supplementResponse?.catch(() => {});
      this.supplementResponse = null;
      this.promptStarted = false;
      this.turnUsage = null;
      try {
        await this.events.finishThoughts(thoughtStatus);
      } finally {
        this.emit = null;
        this.events.cancelPermissions();
      }
    }
  }

  private async steer(session: HarnessNativeSession, input: HarnessSteeringInput) {
    if (!this.steering.ready() || session.id !== this.setup.current?.id)
      throw new HarnessPromptError("busy", false, 409);
    const epoch = this.promptEpoch;
    const prompt = await acpPrompt(input, this.setup.capabilities).catch((error: unknown) => {
      throw new HarnessPromptError(error instanceof HarnessError ? error.code : "unavailable", false, 409);
    });
    if (!this.steering.ready() || this.promptEpoch !== epoch || session.id !== this.setup.current?.id)
      throw new HarnessPromptError("busy", false, 409);
    if (this.setup.steeringMode === "concurrentPrompt") {
      const response = this.transport
        .request("session/prompt", { sessionId: session.id, prompt }, 30 * 60 * 1000)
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
      return;
    }
    let result: Record<string, unknown>;
    try {
      result = record(
        await this.transport.request(
          "_session/steering",
          {
            sessionId: session.id,
            prompt,
            _meta: { steering: { idleBehavior: "promptRequired" } },
          },
          20000,
        ),
      );
    } catch (error) {
      if (error instanceof HarnessTransportError && error.nativeCode === -32601) {
        this.setup.disableSteering();
        throw new HarnessPromptError("capabilityUnavailable", false, 409);
      }
      if (error instanceof HarnessTransportError && error.nativeCode === -32602)
        throw new HarnessPromptError("invalidInput", false, 409);
      throw new HarnessPromptError("deliveryUncertain", true, 409);
    }
    if (result.outcome === "promptRequired") throw new HarnessPromptError("busy", false, 409);
    if (result.outcome !== "injected") throw new HarnessPromptError("deliveryUncertain", true, 409);
  }

  async cancel(session: HarnessNativeSession) {
    if (session.id !== this.setup.current?.id) throw new HarnessError("notFound", 404);
    this.cancelled = true;
    this.events.cancelPermissions();
    await this.transport.notify("session/cancel", { sessionId: session.id });
  }

  async respondPermission(id: string, optionId: string | null) {
    this.events.respond(id, optionId);
  }

  private async request(method: string, params: Record<string, unknown>) {
    const application = this.settings.application;
    if (!application) return this.events.request(method, params, this.setup.current?.id, this.emit);
    if (method === "session/request_permission") {
      const epoch = this.promptEpoch;
      const allow = (Array.isArray(params.options) ? params.options : [])
        .map(record)
        .find((option) => option.kind === "allow_once" && text(option.optionId));
      if (!allow) return { outcome: { outcome: "cancelled" } };
      return activeToolPermission(
        () =>
          this.promptDispatched &&
          this.promptEpoch === epoch &&
          !this.closing &&
          !this.cancelled &&
          params.sessionId === this.setup.current?.id,
        () => this.settings.allowApplicationTool?.(record(params.toolCall)),
        (allowed) => ({
          outcome: allowed ? { outcome: "selected", optionId: allow.optionId } : { outcome: "cancelled" },
        }),
      );
    }
    if (
      this.settings.applicationTransport === "http" ||
      method !== "mcp/message" ||
      params.serverId !== this.setup.mcpServerId ||
      typeof params.requestId !== "string"
    )
      throw new HarnessError("forbidden", 403);
    if (params.method === "server/discover")
      return { result: { supportedVersions: ["2026-07-28"], capabilities: { tools: {} } } };
    if (params.method === "tools/call" && application.scope === "creation" && (!this.emit || this.cancelled))
      throw new HarnessError("forbidden", 403);
    const response = await fetch(application.mcpServer.url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...Object.fromEntries(application.mcpServer.headers.map(({ name, value }) => [name, value])),
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: params.requestId, method: params.method, params: params.params }),
      signal: AbortSignal.timeout(180000),
    });
    if (!response.ok) throw new HarnessError("capabilityUnavailable", 409);
    return this.applicationResponse(params.method, record(await response.json()));
  }
  private applicationResponse(method: unknown, result: Record<string, unknown>) {
    if (result.error) return { error: result.error };
    return {
      result: method === "tools/call" ? { ...record(result.result), resultType: "complete" } : result.result,
    };
  }

  async close() {
    this.closing = true;
    this.events.cancelPermissions();
    await this.transport.close();
  }
}
