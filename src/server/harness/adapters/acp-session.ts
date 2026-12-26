import { acpTurnIdleTimeout } from "./turn-idle-timeout.js";
import type { ContextOccupancyObservation } from "../../../shared/harness/context-budget.js";
import { HarnessError, HarnessPromptError } from "../../../shared/harness/contracts.js";
import { addTokenCounts, tokenUsage } from "../../../shared/engine/usage.js";
import type { TokenCount } from "../../../shared/engine/types.js";
import type {
  HarnessAgent,
  HarnessAgentEmit,
  HarnessNativeSession,
  HarnessOpenOptions,
  HarnessPrompt,
  HarnessSteering,
  HarnessSteeringInput,
} from "../ports.js";
import { AcpTurnEvents, acpPrompt, acpRecord as record, acpText as text } from "./acp.js";
import { AcpSteering } from "./acp-steering.js";
import { activeToolPermission } from "./active-tool-permission.js";
import { HarnessStdioTransport } from "./stdio.js";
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

interface AcpTurnUsageState {
  total?: TokenCount;
  last?: TokenCount;
  gaugeUsed?: number;
  gaugeSize?: number;
  compacted?: boolean;
}

function lastRequestOccupancy(count: TokenCount | undefined): number | undefined {
  if (!count) return undefined;
  if (count.totalTokens !== undefined) return count.totalTokens;
  if (count.inputTokens !== undefined || count.outputTokens !== undefined)
    return (count.inputTokens ?? 0) + (count.outputTokens ?? 0);
  return undefined;
}

function recordAcpUsageUpdate(
  state: AcpTurnUsageState,
  update: Record<string, unknown>,
  reportedUsageFromUpdate?: (update: Record<string, unknown>) => unknown,
): void {
  if (update.sessionUpdate === "usage_update") {
    // ACP usage_update is an instantaneous context occupancy gauge, not a cumulative billing counter.
    if (typeof update.used === "number" && Number.isSafeInteger(update.used) && update.used >= 0)
      state.gaugeUsed = update.used;
    if (typeof update.size === "number" && Number.isSafeInteger(update.size) && update.size > 0)
      state.gaugeSize = update.size;
  }
  if (update.sessionUpdate === "context_compacted" || record(update._meta).compacted === true) {
    state.compacted = true;
    state.gaugeUsed = undefined;
    state.last = undefined;
  }
  if (reportedUsageFromUpdate) {
    const usage = acpReportedUsage(reportedUsageFromUpdate(update));
    if (usage) {
      state.total = addTokenCounts(state.total, usage);
      // Track the latest individual model call separately from cumulative turn billing.
      state.last = usage;
    }
  }
}

function acpContextObservation(state: AcpTurnUsageState): ContextOccupancyObservation | undefined {
  const occupiedTokens = state.gaugeUsed ?? lastRequestOccupancy(state.last);
  const contextWindow = state.gaugeSize;
  if (occupiedTokens !== undefined) {
    return {
      source: "provider",
      occupiedTokens,
      ...(contextWindow !== undefined ? { contextWindow } : {}),
      ...(state.compacted ? { compacted: true } : {}),
    };
  }
  if (contextWindow !== undefined || state.compacted) {
    return {
      source: "unknown",
      ...(contextWindow !== undefined ? { contextWindow } : {}),
      ...(state.compacted ? { compacted: true } : {}),
    };
  }
  return undefined;
}

/** Owns ACP turn dispatch, steering and the active approval lifetime. */
export class AcpSessionAgent implements HarnessAgent {
  private readonly transport: HarnessStdioTransport;
  private readonly events: AcpTurnEvents;
  private readonly setup: AcpSessionSetup;
  private readonly turnSteering: AcpSteering;
  private emit: HarnessAgentEmit | null = null;
  private promptEpoch = 0;
  private closing = false;
  private cancelled = false;
  private promptDispatched = false;
  private turnUsage: AcpTurnUsageState | null = null;
  readonly steering: HarnessSteering = {
    ready: () => this.promptDispatched && !this.cancelled && !this.closing && this.turnSteering.ready(),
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
    this.turnSteering = new AcpSteering(
      this.transport,
      () => this.setup.steeringMode,
      () => this.setup.disableSteering(),
      settings.queuedSteering,
    );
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
    this.turnSteering.observe(update);
    if (!this.setup.apply(update) && this.emit) {
      if (this.turnUsage) recordAcpUsageUpdate(this.turnUsage, update, this.settings.reportedUsageFromUpdate);
      await this.events.update(update, this.emit);
    }
  }

  async prompt(session: HarnessNativeSession, input: HarnessPrompt, emit: HarnessAgentEmit) {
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
        throw HarnessPromptError.beforeDispatch(error);
      }
      if (this.cancelled) return { stopReason: "cancelled" as const };
      this.turnUsage = {};
      this.promptDispatched = true;
      this.turnSteering.begin(session.id);
      const initial = record(
        await this.transport.request(
          "session/prompt",
          { sessionId: session.id, prompt },
          acpTurnIdleTimeout(session.id),
        ),
      );
      this.promptDispatched = false;
      const result = await this.turnSteering.settle(initial);
      if (result.stopReason === "cancelled") return { stopReason: "cancelled" as const };
      if (result.stopReason !== "end_turn") throw new HarnessError("deliveryUncertain", 409);
      // A terminal turn total takes precedence; notification counters are the fallback, never an additional total.
      const usage = acpReportedUsage(result.usage) ?? this.turnUsage.total;
      const context = acpContextObservation(this.turnUsage);
      thoughtStatus = "complete";
      return { stopReason: "complete" as const, usage, ...(context ? { context } : {}) };
    } catch (error) {
      if (error instanceof Error && "nativeCode" in error && error.nativeCode === -32800)
        return { stopReason: "cancelled" as const };
      throw error;
    } finally {
      this.promptDispatched = false;
      await this.turnSteering.finish();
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
      throw HarnessPromptError.beforeDispatch(error, 409);
    });
    if (!this.steering.ready() || this.promptEpoch !== epoch || session.id !== this.setup.current?.id)
      throw new HarnessPromptError("busy", false, 409);
    return this.turnSteering.send(session.id, prompt);
  }

  async cancel(session: HarnessNativeSession) {
    if (session.id !== this.setup.current?.id) throw new HarnessError("notFound", 404);
    this.cancelled = true;
    this.turnSteering.stop();
    this.events.cancelPermissions();
    await this.transport.notify("session/cancel", { sessionId: session.id });
  }

  async respondPermission(id: string, optionId: string | null) {
    this.events.respond(id, optionId);
    if (this.setup.current)
      this.transport.noteActivity("session/request_permission", { sessionId: this.setup.current.id });
  }

  // Check turn ownership again at write time. Persistent grants could affect other sessions.
  private approveOnce(
    params: Record<string, unknown>,
    authorize: () => boolean | undefined | Promise<boolean | undefined>,
  ) {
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
      authorize,
      (allowed) => ({
        outcome: allowed ? { outcome: "selected", optionId: allow.optionId } : { outcome: "cancelled" },
      }),
    );
  }

  private async request(method: string, params: Record<string, unknown>) {
    const application = this.settings.application;
    if (!application) {
      if (method === "mcp/message") {
        const tools = this.setup.memoryTools;
        if (
          !tools ||
          params.serverId !== this.setup.mcpServerId ||
          !["string", "number"].includes(typeof params.requestId) ||
          (params.sessionId !== undefined && params.sessionId !== this.setup.current?.id) ||
          (params.method === "tools/call" && (!this.emit || this.cancelled))
        )
          throw new HarnessError("forbidden", 403);
        return tools.message(params);
      }
      const callback = this.turnSteering.callback(method, params);
      if (callback) return callback;
      if (method === "session/request_permission" && this.settings.permissionMode === "full-access")
        return this.approveOnce(params, () => true);
      const request = () => this.events.request(method, params, this.setup.current?.id, this.emit);
      return method === "session/request_permission" ? this.turnSteering.permission(request) : request();
    }
    if (method === "session/request_permission")
      return this.approveOnce(params, () => this.settings.allowApplicationTool?.(record(params.toolCall)));
    return callApplication(
      this.settings,
      application,
      this.setup.mcpServerId,
      method,
      params,
      Boolean(this.emit && !this.cancelled),
    );
  }
  async close() {
    this.closing = true;
    this.turnSteering.stop();
    this.events.cancelPermissions();
    await this.transport.close();
  }
}

async function callApplication(
  settings: AcpSessionOptions,
  application: NonNullable<AcpSessionOptions["application"]>,
  serverId: string,
  method: string,
  params: Record<string, unknown>,
  active: boolean,
) {
  if (
    settings.applicationTransport === "http" ||
    method !== "mcp/message" ||
    params.serverId !== serverId ||
    typeof params.requestId !== "string"
  )
    throw new HarnessError("forbidden", 403);
  if (params.method === "server/discover")
    return { result: { supportedVersions: ["2026-07-28"], capabilities: { tools: {} } } };
  if (params.method === "tools/call" && application.scope === "creation" && !active)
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
  return applicationResponse(params.method, record(await response.json()));
}
function applicationResponse(method: unknown, result: Record<string, unknown>) {
  if (result.error) return { error: result.error };
  return {
    result: method === "tools/call" ? { ...record(result.result), resultType: "complete" } : result.result,
  };
}
