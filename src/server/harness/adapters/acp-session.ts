import { resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { HarnessError, HarnessPromptError, type HarnessPermissionMode } from "../../../shared/harness/contracts.js";
import { tokenUsage } from "../../../shared/engine/usage.js";
import type {
  HarnessAgent,
  HarnessAgentInfo,
  HarnessApplicationPolicy,
  HarnessNativeSession,
  HarnessOpenOptions,
  HarnessPrompt,
  HarnessSteering,
  HarnessSteeringInput,
} from "../ports.js";
import { AcpTurnEvents, acpPrompt, acpRecord as record, acpText as text, type AcpEmit } from "./acp.js";
import {
  HarnessStdioTransport,
  HarnessTransportError,
  type HarnessRemoteAcpConnection,
  type HarnessStdioOptions,
} from "./stdio.js";

export type AcpLaunchOptions =
  | Pick<HarnessStdioOptions, "command" | "cwd" | "env">
  | { socketPath: string; cwd: string }
  | HarnessRemoteAcpConnection;
interface AcpSessionOptions {
  args: readonly string[];
  effortId: string;
  permissionMode: "ask" | "always-approve";
  permissionModes: HarnessPermissionMode[];
  nativeModes?: Readonly<Partial<Record<HarnessPermissionMode, string>>>;
  checkAuthStatus?: boolean;
  supportsConcurrentPromptSteering?(agent: Record<string, unknown>): boolean;
  application?: HarnessApplicationPolicy;
  applicationTransport?: "http";
  applicationMeta?: Record<string, unknown>;
  allowApplicationTool?(tool: Record<string, unknown>): boolean | Promise<boolean>;
}

function supportsExplicitActiveSteering(result: Record<string, unknown>) {
  const steering = record(record(result._meta).steering);
  if (steering.supported !== true) return false;
  if (steering.idleBehavior === "promptRequired") return true;
  const agent = record(result.agentInfo);
  if (agent.name !== "@agentclientprotocol/claude-agent-acp") return false;
  const version = /^(\d+)\.(\d+)\.(\d+)$/.exec(text(agent.version));
  if (!version) return false;
  const major = Number(version[1]),
    minor = Number(version[2]),
    patch = Number(version[3]);
  // Older extension versions may start a detached turn if the current turn has already settled.
  return major > 0 || minor > 110 || (minor === 110 && patch >= 1);
}

/** The ACP agent owns its native model configuration and session state. */
export class AcpSessionAgent implements HarnessAgent {
  private readonly transport: HarnessStdioTransport;
  private readonly events = new AcpTurnEvents();
  private readonly info: HarnessAgentInfo = {
    capabilities: {
      text: true,
      imageInput: false,
      fileInput: false,
      tools: true,
      permissions: true,
      permissionModes: [],
      load: false,
      models: false,
      imageGeneration: "unknown",
    },
    models: [],
    currentModel: null,
    commands: [],
  };
  private initialized?: Promise<HarnessAgentInfo>;
  private restoreMethod?: "session/resume" | "session/load";
  private session?: HarnessNativeSession;
  private emit: AcpEmit | null = null;
  private cancelled = false;
  private promptDispatched = false;
  private steeringMode: "extension" | "concurrentPrompt" | null = null;
  private promptStarted = false;
  private supplementResponse: Promise<Record<string, unknown>> | null = null;
  readonly steering: HarnessSteering = {
    ready: () =>
      this.promptDispatched &&
      !this.cancelled &&
      (this.steeringMode === "extension" ||
        (this.steeringMode === "concurrentPrompt" && this.promptStarted && !this.supplementResponse)),
    send: (session, input) => this.steer(session, input),
  };
  private options: Record<string, unknown>[] = [];
  private readonly discoveredModels = new Map<string, HarnessAgentInfo["models"][number]>();
  private defaultModel: string | null = null;
  private permissionMode: HarnessPermissionMode = "ask";
  private readonly mcpServerId = randomUUID();

  constructor(
    private readonly launch: AcpLaunchOptions,
    private readonly settings: AcpSessionOptions,
  ) {
    if ("remoteEndpoint" in launch && (settings.applicationTransport === "http" || settings.application?.nativeOutput))
      throw new HarnessError("capabilityUnavailable", 409);
    this.info.capabilities.permissionModes = settings.permissionModes;
    this.transport = new HarnessStdioTransport({
      ...("command" in launch ? { ...launch, args: settings.args } : launch),
      onNotification: (method, params) => this.notification(method, params),
      onRequest: (method, params) => this.request(method, params),
    });
  }

  initialize() {
    return (this.initialized ??= (async () => {
      const result = record(
        await this.transport.request("initialize", {
          protocolVersion: 1,
          clientInfo: { name: "PandaForce", version: "1" },
          clientCapabilities: {},
        }),
      );
      if (result.protocolVersion !== 1) throw new HarnessError("invalidProtocol", 503);
      this.info.protocol = "acp/1";
      const capabilities = record(result.agentCapabilities);
      if (!this.settings.application) {
        if (supportsExplicitActiveSteering(result)) this.steeringMode = "extension";
        else if (this.settings.supportsConcurrentPromptSteering?.(record(result.agentInfo)))
          this.steeringMode = "concurrentPrompt";
      }
      const prompts = record(capabilities.promptCapabilities);
      if (
        (this.settings.application || "remoteEndpoint" in this.launch) &&
        record(capabilities.mcpCapabilities)[this.settings.applicationTransport ?? "acp"] !== true
      )
        throw new HarnessError("capabilityUnavailable", 409);
      if (this.settings.checkAuthStatus) {
        if (!("status" in record(capabilities.auth))) throw new HarnessError("invalidProtocol", 503);
        const { state } = record(await this.transport.request("auth/status"));
        if (state === "unauthenticated") throw new HarnessError("authentication", 503);
        if (state !== "authenticated" && state !== "unknown") throw new HarnessError("invalidProtocol", 503);
      }
      this.info.capabilities.imageInput = prompts.image === true;
      this.info.capabilities.fileInput = !("remoteEndpoint" in this.launch) && prompts.embeddedContext === true;
      if ("resume" in record(capabilities.sessionCapabilities)) this.restoreMethod = "session/resume";
      else if (capabilities.loadSession === true) this.restoreMethod = "session/load";
      this.info.capabilities.load = !!this.restoreMethod;
      return this.info;
    })());
  }

  private async open(cwd: string, id: string | undefined, options: HarnessOpenOptions = {}) {
    const { model, discoverModels } = options;
    const application = this.settings.application;
    const permissionMode = application ? "ask" : (options.permissionMode ?? "ask");
    if (application && id) throw new HarnessError("capabilityUnavailable", 409);
    if (this.session || resolve(cwd) !== resolve(this.launch.cwd)) throw new HarnessError("workspaceUnavailable", 409);
    if (
      this.settings.nativeModes
        ? !this.settings.nativeModes[permissionMode]
        : permissionMode !== this.settings.permissionMode
    )
      throw new HarnessError("capabilityUnavailable", 409);
    await this.initialize();
    const method = id ? this.restoreMethod : "session/new";
    if (!method) throw new HarnessError("capabilityUnavailable", 409);
    const result = record(
      await this.transport.request(method, {
        cwd: "remoteWorkspace" in this.launch ? this.launch.remoteWorkspace : cwd,
        mcpServers:
          !application || application.scope === "project-memory"
            ? []
            : this.settings.applicationTransport === "http"
              ? [application.mcpServer]
              : [{ type: "acp", name: application.mcpServer.name, serverId: this.mcpServerId }],
        ...(this.settings.applicationMeta ? { _meta: this.settings.applicationMeta } : {}),
        ...(id ? { sessionId: id } : {}),
      }),
    );
    const nativeId = text(result.sessionId) || id;
    if (!nativeId || (id && id !== nativeId)) throw new HarnessError("invalidProtocol", 503);
    this.session = { id: nativeId, cwd, info: this.info };
    this.updateOptions(result.configOptions);
    this.permissionMode = permissionMode;
    if (model) await this.select("model", model);
    await this.selectPermissionMode();
    if (discoverModels) await this.discoverModels();
    return this.session;
  }

  create(cwd: string, options?: HarnessOpenOptions) {
    return this.open(cwd, undefined, options);
  }

  load(id: string, cwd: string, options?: HarnessOpenOptions) {
    return this.open(cwd, id, options);
  }

  private option(id: string) {
    return this.options.find((entry) => entry.id === id);
  }

  private choices(option: Record<string, unknown> | undefined) {
    return (Array.isArray(option?.options) ? option.options : [])
      .flatMap((item) => {
        const entry = record(item);
        return Array.isArray(entry.options) ? entry.options.map(record) : [entry];
      })
      .filter((entry) => text(entry.value) && text(entry.name))
      .map((entry) => ({ id: text(entry.value), name: text(entry.name) }));
  }

  private updateOptions(value: unknown) {
    if (!Array.isArray(value)) return;
    this.options = value.map(record);
    const models = this.option("model");
    const thinking = this.option(this.settings.effortId);
    const currentModel = text(models?.currentValue) || null;
    this.defaultModel ??= currentModel;
    this.info.currentModel = currentModel;
    const offered = this.choices(models);
    const current = offered.find((model) => model.id === currentModel);
    if (current) {
      this.discoveredModels.set(current.id, {
        ...current,
        isDefault: current.id === this.defaultModel,
        efforts: this.choices(thinking),
        defaultEffort: text(thinking?.currentValue) || null,
      });
    }
    this.info.models = offered.map(
      (model) =>
        this.discoveredModels.get(model.id) ?? { ...model, isDefault: model.id === this.defaultModel, efforts: [] },
    );
    this.info.capabilities.models = this.info.models.length > 0;
    if (this.settings.nativeModes) {
      const offeredModes = new Set(this.choices(this.option("mode")).map((choice) => choice.id));
      this.info.capabilities.permissionModes = this.settings.permissionModes.filter((mode) =>
        offeredModes.has(this.settings.nativeModes![mode]!),
      );
    }
  }

  private async discoverModels() {
    const current = this.info.currentModel;
    if (!current) return;
    const candidates = this.info.models.filter(({ id }) => id !== current).slice(0, 24);
    for (const { id } of candidates) {
      try {
        await this.select("model", id);
      } catch (error) {
        if (!(error instanceof HarnessError) || !["capabilityUnavailable", "invalidInput"].includes(error.code))
          throw error;
      }
    }
    await this.select("model", current);
  }

  private async selectPermissionMode() {
    if (this.settings.nativeModes && !this.info.capabilities.permissionModes?.includes(this.permissionMode))
      throw new HarnessError("capabilityUnavailable", 409);
    await this.select("mode", this.settings.nativeModes?.[this.permissionMode] ?? "default");
  }

  private async select(configId: string, value: string) {
    const option = this.option(configId);
    if (option?.currentValue === value) return;
    if (!this.choices(option).some((choice) => choice.id === value))
      throw new HarnessError("capabilityUnavailable", 409);
    const result = record(
      await this.transport
        .request("session/set_config_option", {
          sessionId: this.session!.id,
          configId,
          value,
        })
        .catch((error: unknown) => {
          if (error instanceof HarnessTransportError && error.nativeCode === -32602)
            throw new HarnessError("capabilityUnavailable", 409);
          throw error;
        }),
    );
    this.updateOptions(result.configOptions);
    if (this.option(configId)?.currentValue !== value) throw new HarnessError("capabilityUnavailable", 409);
  }

  private async notification(method: string, params: Record<string, unknown>) {
    if (method !== "session/update" || !this.session || params.sessionId !== this.session.id) return;
    const update = record(params.update);
    if (update.sessionUpdate === "config_option_update") this.updateOptions(update.configOptions);
    else if (update.sessionUpdate === "available_commands_update")
      this.info.commands = (Array.isArray(update.availableCommands) ? update.availableCommands : [])
        .map((command) => text(record(command).name))
        .filter(Boolean);
    else if (this.emit) {
      if (
        this.steeringMode === "concurrentPrompt" &&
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
    if (this.emit || this.session?.id !== session.id) throw new HarnessPromptError("busy", false, 409);
    if (input.continuation) this.cancelled = false;
    this.emit = emit;
    try {
      let prompt: Awaited<ReturnType<typeof acpPrompt>>;
      try {
        if (input.model && this.info.currentModel !== input.model) {
          await this.select("model", input.model);
          if (this.settings.nativeModes) await this.selectPermissionMode();
        }
        if (input.effort) await this.select(this.settings.effortId, input.effort);
        prompt = await acpPrompt(input, this.info.capabilities);
        if (input.beforeDispatch) await input.beforeDispatch();
      } catch (error) {
        throw new HarnessPromptError(
          error instanceof HarnessError ? error.code : "unavailable",
          false,
          error instanceof HarnessError ? error.status : 503,
        );
      }
      if (this.cancelled) return { stopReason: "cancelled" as const };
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
      const reported = record(result.usage);
      const usage = tokenUsage({
        total: {
          inputTokens: reported.inputTokens,
          outputTokens: reported.outputTokens,
          totalTokens: reported.totalTokens,
          cachedInputTokens: reported.cachedReadTokens,
          cacheWriteInputTokens: reported.cachedWriteTokens,
          reasoningOutputTokens: reported.thoughtTokens,
        },
      })?.total;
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
      this.emit = null;
      this.events.cancelPermissions();
    }
  }

  private async steer(session: HarnessNativeSession, input: HarnessSteeringInput) {
    if (!this.steering.ready() || session.id !== this.session?.id) throw new HarnessPromptError("busy", false, 409);
    const prompt = await acpPrompt(input, this.info.capabilities).catch((error: unknown) => {
      throw new HarnessPromptError(error instanceof HarnessError ? error.code : "unavailable", false, 409);
    });
    if (!this.steering.ready()) throw new HarnessPromptError("busy", false, 409);
    if (this.steeringMode === "concurrentPrompt") {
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
        this.steeringMode = null;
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
    if (session.id !== this.session?.id) throw new HarnessError("notFound", 404);
    this.cancelled = true;
    this.events.cancelPermissions();
    await this.transport.notify("session/cancel", { sessionId: session.id });
  }

  async respondPermission(id: string, optionId: string | null) {
    this.events.respond(id, optionId);
  }

  private async request(method: string, params: Record<string, unknown>) {
    const application = this.settings.application;
    if (!application) return this.events.request(method, params, this.session?.id, this.emit);
    if (method === "session/request_permission") {
      if (
        this.emit &&
        !this.cancelled &&
        params.sessionId === this.session?.id &&
        (await this.settings.allowApplicationTool?.(record(params.toolCall)))
      ) {
        const allow = (Array.isArray(params.options) ? params.options : [])
          .map(record)
          .find((option) => option.kind === "allow_once" && text(option.optionId));
        if (allow) return { outcome: { outcome: "selected", optionId: allow.optionId } };
      }
      return { outcome: { outcome: "cancelled" } };
    }
    if (
      this.settings.applicationTransport === "http" ||
      method !== "mcp/message" ||
      params.serverId !== this.mcpServerId ||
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
    this.events.cancelPermissions();
    await this.transport.close();
  }
}
