import type { HarnessOpenOptions } from "../ports.js";
import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { HarnessError, type HarnessPermissionMode } from "../../../shared/harness/contracts.js";
import { recordOrEmpty as record, textOrEmpty as text } from "../../../shared/records.js";
import type { HarnessAgentInfo, HarnessApplicationPolicy, HarnessNativeSession } from "../ports.js";
import type { HarnessStdioOptions, HarnessStdioTransport } from "./stdio.js";

export type ZCodeAdapterOptions = (
  Pick<HarnessStdioOptions, "command" | "cwd" | "env"> | { socketPath: string; cwd: string }
) & {
  providerId: string;
  model: string;
  efforts?: string[];
  defaultEffort?: string;
  application?: HarnessApplicationPolicy;
  cleanup?(): Promise<void>;
};

const activeMode = (snapshot: Record<string, unknown>) =>
  text(record(record(snapshot.settings).permission).mode) || text(record(snapshot.session).mode);

/** Owns native capability discovery, workspace binding and permission mode confirmation. */
export class ZCodeSessionSetup {
  private readonly info: HarnessAgentInfo;
  private discovery?: Promise<HarnessAgentInfo>;
  private native?: HarnessNativeSession;
  private guideEnabled = false;

  constructor(
    private readonly transport: Pick<HarnessStdioTransport, "request">,
    private readonly options: ZCodeAdapterOptions,
  ) {
    this.info = {
      capabilities: {
        text: true,
        imageInput: false,
        fileInput: false,
        tools: true,
        permissions: true,
        permissionModes: ["ask", "full-access"],
        load: true,
        models: true,
        imageGeneration: "unknown",
      },
      models: [
        {
          id: options.model,
          name: options.model,
          isDefault: true,
          defaultEffort: options.defaultEffort,
          efforts: (options.efforts ?? []).map((id) => ({ id, name: id })),
        },
      ],
      currentModel: options.model,
      commands: [],
    };
  }

  get current() {
    return this.native;
  }

  get guideSupported() {
    return this.guideEnabled;
  }

  disableGuide() {
    this.guideEnabled = false;
  }

  selection(effort = this.options.defaultEffort) {
    return {
      providerId: this.options.providerId,
      modelId: this.options.model,
      ...(effort ? { options: { reasoningLevel: effort } } : {}),
    };
  }

  initialize() {
    return (this.discovery ??= this.transport.request("runtime/capabilities").then(async (value) => {
      if (record(value).sessionWorkspaceRouting !== true) throw new HarnessError("invalidProtocol", 503);
      this.info.protocol = "zcode-app-server/session-workspace";
      if (!this.options.application) {
        const commandId = randomUUID();
        const reply = record(
          await this.transport
            .request("v4/commands/query", { commands: [{ sessionId: null, commandId }], clock: true }, 3000)
            .catch(() => null),
        );
        this.guideEnabled = !!text(record(reply.clock).instanceId);
      }
      return this.info;
    }));
  }

  async open(
    cwd: string,
    id?: string,
    permissionMode: HarnessPermissionMode = "ask",
    memory?: HarnessOpenOptions["memoryTools"],
  ) {
    const application = this.options.application;
    if (
      permissionMode !== "ask" &&
      permissionMode !== "full-access" &&
      !(application && permissionMode === "always-approve")
    )
      throw new HarnessError("capabilityUnavailable", 409);
    if (application && (id || permissionMode === "full-access")) throw new HarnessError("capabilityUnavailable", 409);
    if (resolve(cwd) !== resolve(this.options.cwd)) throw new HarnessError("workspaceUnavailable", 409);
    await this.initialize();
    const workspace = { workspacePath: cwd, workspaceKey: cwd };
    const model = this.selection();
    const tools = application?.toolNames?.map((name) => `mcp__${application.mcpServer.name}__${name}`) ?? [];
    const server = !id && !application && "command" in this.options ? await memory?.http() : undefined;
    if (application?.nativeOutput) tools.push("Write");
    const result = record(
      await (id
        ? this.transport.request("session/resume", { sessionId: id, workspace })
        : this.transport.request("session/create", {
            workspace,
            model,
            mode: "build",
            persistence: this.guideEnabled ? "deferred" : "immediate",
            titleGenerationEnabled: false,
            ...(server ? { mcpServers: [{ ...server, alwaysLoad: true }] } : {}),
            ...(application
              ? {
                  mcpServers:
                    application.scope === "project-memory" ? [] : [{ ...application.mcpServer, alwaysLoad: true }],
                  // A nonempty list keeps discovery sessions closed to native tools as well.
                  toolAllowlist: tools.length ? tools : ["pandaforce_no_tools"],
                }
              : {}),
          })),
    );
    const native = record(result.session),
      sessionId = text(native.sessionId);
    const nativeCwd = text(record(native.workspace).workspacePath);
    if (!sessionId || (id && sessionId !== id)) throw new HarnessError("invalidProtocol", 503);
    if (!nativeCwd || resolve(nativeCwd) !== resolve(cwd)) throw new HarnessError("workspaceUnavailable", 409);
    // ZCode can restore a session in build mode even if the previous process confirmed full access.
    const mode = permissionMode === "full-access" ? "yolo" : "build";
    if (activeMode(result) !== mode) {
      const result = record(await this.transport.request("session/setMode", { sessionId, mode }));
      const applied = record(result.session);
      if (applied.sessionId !== sessionId || activeMode(result) !== mode)
        throw new HarnessError("capabilityUnavailable", 409);
    }
    await this.transport.request("session/subscribe", { sessionId, deliveryKind: "desktop-continuous" });
    this.native = { id: sessionId, cwd, info: this.info, ...(server ? { memoryChannel: "http" as const } : {}) };
    return this.native;
  }
}
