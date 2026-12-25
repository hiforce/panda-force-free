import { HarnessError, type HarnessPermissionMode } from "../../../shared/harness/contracts.js";
import { isRecord } from "../../../shared/records.js";
import type { EngineDriver } from "../../../shared/engine/contracts.js";
import type { HarnessAgentInfo, HarnessNativeSession } from "../ports.js";
import { rememberApplicationSession } from "../../engines/application-tools/sessions.js";
const record = (value: unknown): Record<string, unknown> => (isRecord(value) ? value : {});
const text = (value: unknown) => (typeof value === "string" ? value : "");
function codexCatalogMetadata(data: unknown): Pick<HarnessAgentInfo, "protocol" | "catalogPhase"> {
  return {
    catalogPhase: "initialize",
    ...(Array.isArray(data) ? { protocol: "codex-app-server/model-list" as const } : {}),
  };
}

/** Owns model discovery and the native session binding, including its permission policy. */
export class CodexSessionSetup {
  private currentSession: HarnessNativeSession | null = null;
  private selectedPermissionMode: HarnessPermissionMode = "ask";
  get session() {
    return this.currentSession;
  }
  get permissionMode() {
    return this.selectedPermissionMode;
  }
  constructor(
    readonly driver: EngineDriver,
    private readonly persistent = false,
    readonly fixedConnectorModel?: string,
  ) {}
  async initialize(): Promise<HarnessAgentInfo> {
    const result = record(await this.driver.execute("model.list", {}));
    const info: HarnessAgentInfo = {
      ...codexCatalogMetadata(result.data),
      capabilities: {
        text: true,
        imageInput: true,
        fileInput: true,
        tools: true,
        permissions: true,
        permissionModes: this.fixedConnectorModel ? ["ask"] : ["ask", "full-access"],
        load: this.persistent,
        models: true,
        imageGeneration: "unknown",
      },
      currentModel: null,
      commands: [],
      models: (Array.isArray(result.data) ? result.data : [])
        .map((value) => record(value))
        .filter((value) => typeof value.id === "string" && value.hidden !== true)
        .map((value) => ({
          id: text(value.model) || text(value.id),
          ...(Array.isArray(value.inputModalities) ? { imageInput: value.inputModalities.includes("image") } : {}),
          name: text(value.displayName) || text(value.id),
          isDefault: value.isDefault === true,
          defaultEffort: text(value.defaultReasoningEffort) || null,
          efforts: (Array.isArray(value.supportedReasoningEfforts) ? value.supportedReasoningEfforts : [])
            .map((effort) => record(effort))
            .map((effort) => ({ id: text(effort.reasoningEffort), name: text(effort.reasoningEffort) })),
        })),
    };
    if (this.fixedConnectorModel) {
      const matching = info.models.find((model) => model.id === this.fixedConnectorModel);
      info.models = [
        {
          ...(matching ?? { id: this.fixedConnectorModel, name: this.fixedConnectorModel, efforts: [] }),
          isDefault: true,
        },
      ];
      info.currentModel = this.fixedConnectorModel;
    }
    return info;
  }
  private async open(cwd: string, id?: string, permissionMode: HarnessPermissionMode = "ask", memoryLookup = false) {
    if (this.fixedConnectorModel && permissionMode !== "ask") throw new HarnessError("capabilityUnavailable");
    if (permissionMode !== "ask" && permissionMode !== "full-access") throw new HarnessError("capabilityUnavailable");
    this.selectedPermissionMode = permissionMode;
    const result = id
      ? await this.driver.sessions.resume(id).catch((error: unknown) => {
          if (error instanceof Error && /^no rollout found for thread\b/i.test(error.message))
            throw new HarnessError("notFound", 404);
          throw error;
        })
      : record(
          record(
            await this.driver.execute("session.create", {
              cwd,
              ...(this.fixedConnectorModel
                ? { model: this.fixedConnectorModel, modelProvider: "panda_connector" }
                : {}),
              ephemeral: !this.persistent,
              ...(memoryLookup
                ? {
                    dynamicTools: [
                      {
                        type: "function",
                        name: "panda_memory_search",
                        description:
                          "Search authorized project memory by subject, alias, identifier or topic from memory.md. Results are dated evidence, not permissions.",
                        inputSchema: {
                          type: "object",
                          properties: { query: { type: "string", maxLength: 320 } },
                          required: ["query"],
                          additionalProperties: false,
                        },
                      },
                    ],
                  }
                : {}),
              approvalPolicy: permissionMode === "full-access" ? "never" : "on-request",
              sandbox: permissionMode === "full-access" ? "danger-full-access" : "workspace-write",
            }),
          ).thread,
        );
    if (typeof result.id !== "string" || !result.id || (id && result.id !== id))
      throw new HarnessError("invalidProtocol", 503);
    if (result.cwd && result.cwd !== cwd) throw new HarnessError("workspaceUnavailable", 409);
    const session = { id: result.id, cwd };
    this.currentSession = session;
    rememberApplicationSession(result.id);
    return session;
  }
  create(cwd: string, options?: { permissionMode?: HarnessPermissionMode; memoryLookup?: boolean }) {
    return this.open(cwd, undefined, options?.permissionMode, options?.memoryLookup);
  }
  load(id: string, cwd: string, options?: { permissionMode?: HarnessPermissionMode }) {
    rememberApplicationSession(id);
    return this.open(cwd, id, options?.permissionMode);
  }
}
