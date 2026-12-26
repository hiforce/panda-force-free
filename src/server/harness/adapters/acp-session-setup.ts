import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { HarnessError, type HarnessPermissionMode } from "../../../shared/harness/contracts.js";
import type { HarnessContextPolicy } from "../../../shared/harness/context-budget.js";
import { recordOrEmpty as record, textOrEmpty as text } from "../../../shared/records.js";
import type {
  HarnessAgentInfo,
  HarnessApplicationPolicy,
  HarnessNativeSession,
  HarnessOpenOptions,
  HarnessPrompt,
} from "../ports.js";
import {
  HarnessTransportError,
  type HarnessRemoteAcpConnection,
  type HarnessStdioOptions,
  type HarnessStdioTransport,
} from "./stdio.js";

import type { AcpQueuedSteeringProtocol } from "./acp-queued-steering.js";
import type { AcpSteeringMode } from "./acp-steering.js";

export type AcpLaunchOptions =
  | Pick<HarnessStdioOptions, "command" | "cwd" | "env">
  | { socketPath: string; cwd: string; scopedAgent?: string }
  | HarnessRemoteAcpConnection;
export interface AcpSessionOptions {
  args: readonly string[];
  effortId: string;
  modelForPrompt?(model: string): string;
  permissionModeId?: string;
  permissionMode: "ask" | "always-approve" | "full-access";
  permissionModes: HarnessPermissionMode[];
  nativeModes?: Readonly<Partial<Record<HarnessPermissionMode, string>>>;
  checkAuthStatus?: boolean;
  visibleThoughts?: boolean;
  /** Optional per-provider-request counters delivered through live ACP notifications. */
  reportedUsageFromUpdate?(update: Record<string, unknown>): unknown;
  queuedSteering?: AcpQueuedSteeringProtocol;
  supportsLegacyExplicitSteering?(agent: Record<string, unknown>): boolean;
  supportsConcurrentPromptSteering?(agent: Record<string, unknown>): boolean;
  application?: HarnessApplicationPolicy;
  applicationAgentSupported?(agent: Record<string, unknown>): boolean;
  applicationTransport?: "http";
  applicationMeta?: Record<string, unknown>;
  allowApplicationTool?(tool: Record<string, unknown>): boolean | Promise<boolean>;
  /** Effective context/output policy matching the runtime's generated or loaded native configuration. */
  contextPolicy?: HarnessContextPolicy;
}

function positiveInt(...values: unknown[]): number | undefined {
  for (const value of values) {
    if (typeof value === "number" && Number.isSafeInteger(value) && value > 0) return value;
  }
  return undefined;
}

function modelLimits(entry: Record<string, unknown>) {
  const meta = record(entry._meta);
  const contextTokens = positiveInt(
    meta.contextTokens,
    meta.totalContextTokens,
    meta.contextWindow,
    meta.maxContextTokens,
    entry.contextTokens,
    entry.totalContextTokens,
    entry.contextWindow,
    entry.maxContextTokens,
  );
  const maxOutputTokens = positiveInt(meta.maxOutputTokens, meta.maxTokens, entry.maxOutputTokens, entry.maxTokens);
  return {
    ...(contextTokens !== undefined ? { contextTokens } : {}),
    ...(maxOutputTokens !== undefined ? { maxOutputTokens } : {}),
  };
}

function supportsExplicitActiveSteering(result: Record<string, unknown>, settings: AcpSessionOptions) {
  const steering = record(record(result._meta).steering);
  return (
    steering.supported === true &&
    (steering.idleBehavior === "promptRequired" ||
      settings.supportsLegacyExplicitSteering?.(record(result.agentInfo)) === true)
  );
}

/** Owns native negotiation, configuration and the verified session binding. */
export class AcpSessionSetup {
  private readonly info: HarnessAgentInfo = {
    catalogPhase: "probe",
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
  private options: Record<string, unknown>[] = [];
  private readonly discoveredModels = new Map<string, HarnessAgentInfo["models"][number]>();
  private defaultModel: string | null = null;
  private permissionMode: HarnessPermissionMode = "ask";
  private readonly permissionModeId: string;
  memoryTools?: HarnessOpenOptions["memoryTools"];
  private memoryTransport?: "http" | "acp";
  readonly mcpServerId = randomUUID();
  private steering: AcpSteeringMode = null;

  constructor(
    private readonly transport: Pick<HarnessStdioTransport, "request">,
    private readonly launch: AcpLaunchOptions,
    private readonly settings: AcpSessionOptions,
  ) {
    this.info.capabilities.permissionModes = settings.permissionModes;
    if (settings.contextPolicy) this.info.contextPolicy = structuredClone(settings.contextPolicy);
    this.permissionModeId = settings.permissionModeId ?? "mode";
  }

  get current() {
    return this.session;
  }

  get steeringMode() {
    return this.steering;
  }

  get capabilities() {
    return this.info.capabilities;
  }

  disableSteering() {
    this.steering = null;
  }

  initialize() {
    return (this.initialized ??= (async () => {
      const result = record(
        await this.transport.request("initialize", {
          protocolVersion: 1,
          ...("scopedAgent" in this.launch && this.launch.scopedAgent
            ? { pandaHost: { agent: this.launch.scopedAgent, cwd: this.launch.cwd } }
            : {}),
          clientInfo: { name: "PandaForce", version: "1" },
          clientCapabilities: {},
        }),
      );
      if (result.protocolVersion !== 1) throw new HarnessError("invalidProtocol", 503);
      if (this.settings.applicationAgentSupported && !this.settings.applicationAgentSupported(record(result.agentInfo)))
        throw new HarnessError("capabilityUnavailable", 409);
      this.info.protocol = "acp/1";
      const capabilities = record(result.agentCapabilities);
      const negotiation = negotiate(result, capabilities, this.settings, this.launch);
      this.memoryTransport = negotiation.memoryTransport;
      this.steering = negotiation.steering;
      const prompts = negotiation.prompts;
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

  async open(cwd: string, id: string | undefined, options: HarnessOpenOptions = {}) {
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
    const connection = await sessionTools(this.settings, this.mcpServerId, this.memoryTransport, options);
    this.memoryTools = connection.tools;
    const method = id ? this.restoreMethod : "session/new";
    if (!method) throw new HarnessError("capabilityUnavailable", 409);
    const result = record(
      await this.transport.request(method, {
        cwd: "remoteWorkspace" in this.launch ? this.launch.remoteWorkspace : cwd,
        mcpServers: connection.servers,
        ...(this.settings.applicationMeta ? { _meta: this.settings.applicationMeta } : {}),
        ...(id ? { sessionId: id } : {}),
      }),
    );
    const nativeId = text(result.sessionId) || id;
    if (!nativeId || (id && id !== nativeId)) throw new HarnessError("invalidProtocol", 503);
    this.session = {
      id: nativeId,
      cwd,
      info: this.info,
      ...connection.channel,
    };
    this.updateOptions(result.configOptions);
    this.permissionMode = permissionMode;
    if (model) await this.select("model", model);
    await this.selectPermissionMode();
    if (discoverModels) await this.discoverModels();
    return this.session;
  }

  async prepareModel({ model, effort }: Pick<HarnessPrompt, "model" | "effort">) {
    const selected = model ?? this.info.currentModel;
    const compatible = selected && this.settings.modelForPrompt?.(selected);
    const nativeModel = compatible && this.info.models.some(({ id }) => id === compatible) ? compatible : selected;
    if (nativeModel && this.info.currentModel !== nativeModel) {
      await this.select("model", nativeModel);
      if (this.settings.nativeModes) await this.selectPermissionMode();
    }
    if (effort) await this.select(this.settings.effortId, effort);
  }

  apply(update: Record<string, unknown>) {
    if (update.sessionUpdate === "config_option_update") this.updateOptions(update.configOptions);
    else if (update.sessionUpdate === "available_commands_update") {
      this.info.commands = (Array.isArray(update.availableCommands) ? update.availableCommands : [])
        .map((command) => text(record(command).name))
        .filter(Boolean);
    } else return false;
    return true;
  }

  private option(id: string) {
    return this.options.find((entry) => entry.id === id);
  }

  private updateOptions(value: unknown) {
    if (!Array.isArray(value)) return;
    this.options = value.map(record);
    const models = this.option("model");
    const thinking = this.option(this.settings.effortId);
    const currentModel = text(models?.currentValue) || null;
    this.defaultModel ??= currentModel;
    this.info.currentModel = currentModel;
    const offered = modelChoices(models);
    const current = offered.find((model) => model.id === currentModel);
    if (current) {
      this.discoveredModels.set(current.id, {
        ...current,
        isDefault: current.id === this.defaultModel,
        efforts: choices(thinking),
        defaultEffort: text(thinking?.currentValue) || null,
      });
    }
    this.info.models = offered.map(
      (model) =>
        this.discoveredModels.get(model.id) ?? { ...model, isDefault: model.id === this.defaultModel, efforts: [] },
    );
    this.info.capabilities.models = this.info.models.length > 0;
    if (this.settings.nativeModes) {
      const offeredModes = new Set(choices(this.option(this.permissionModeId)).map((choice) => choice.id));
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
    await this.select(this.permissionModeId, this.settings.nativeModes?.[this.permissionMode] ?? "default");
  }

  private async select(configId: string, value: string) {
    const option = this.option(configId);
    if (option?.currentValue === value) return;
    if (!choices(option).some((choice) => choice.id === value)) throw new HarnessError("capabilityUnavailable", 409);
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
}

async function sessionTools(
  settings: AcpSessionOptions,
  serverId: string,
  transport: "acp" | "http" | undefined,
  options: HarnessOpenOptions,
) {
  const application = settings.application;
  const memory = application ? undefined : options.memoryTools;
  const tools = transport === "acp" ? memory : undefined;
  const http = transport === "http" ? await memory?.http() : undefined;
  const channel = tools || http ? { memoryChannel: transport } : {};
  const servers = application
    ? application.scope === "project-memory"
      ? []
      : settings.applicationTransport === "http"
        ? [application.mcpServer]
        : [{ type: "acp", name: application.mcpServer.name, serverId }]
    : tools
      ? [{ type: "acp", name: "panda", serverId }]
      : http
        ? [http]
        : [];
  return { tools, channel, servers };
}

function optionEntries(option: Record<string, unknown> | undefined) {
  return (Array.isArray(option?.options) ? option.options : []).flatMap((item) => {
    const entry = record(item);
    return Array.isArray(entry.options) ? entry.options.map(record) : [entry];
  });
}

function choices(option: Record<string, unknown> | undefined) {
  return optionEntries(option)
    .filter((entry) => text(entry.value) && text(entry.name))
    .map((entry) => ({ id: text(entry.value), name: text(entry.name) }));
}

function modelChoices(option: Record<string, unknown> | undefined) {
  return optionEntries(option)
    .filter((entry) => text(entry.value) && text(entry.name))
    .map((entry) => ({ id: text(entry.value), name: text(entry.name), ...modelLimits(entry) }));
}

function negotiate(
  result: Record<string, unknown>,
  capabilities: Record<string, unknown>,
  settings: AcpSessionOptions,
  launch: AcpLaunchOptions,
) {
  let memoryTransport: "http" | "acp" | undefined;
  let steering: AcpSteeringMode = null;
  const transports = record(capabilities.mcpCapabilities);
  if (transports.acp === true) memoryTransport = "acp";
  else if (transports.http === true && "command" in launch) memoryTransport = "http";
  if (!settings.application) {
    if (supportsExplicitActiveSteering(result, settings)) steering = "extension";
    else if (settings.queuedSteering?.supports(record(result.agentInfo))) steering = "queued";
    else if (settings.supportsConcurrentPromptSteering?.(record(result.agentInfo))) steering = "concurrentPrompt";
  }
  const prompts = record(capabilities.promptCapabilities);
  if (
    (settings.application || "remoteEndpoint" in launch) &&
    record(capabilities.mcpCapabilities)[settings.applicationTransport ?? "acp"] !== true
  )
    throw new HarnessError("capabilityUnavailable", 409);

  return { memoryTransport, steering, prompts };
}
