import type { ImageEvidence } from "../conversation-history/ports.js";
import type {
  HarnessAttachment,
  HarnessToolKind,
  HarnessCapabilities,
  HarnessModel,
  HarnessRuntime,
  HarnessMessage,
  HarnessPermissionMode,
  HarnessProtocol,
} from "../../shared/harness/contracts.js";
import type { ContextOccupancyObservation, HarnessContextPolicy } from "../../shared/harness/context-budget.js";
import type { TokenCount } from "../../shared/engine/types.js";
export type HarnessImportedMessage = Pick<HarnessMessage, "role" | "text"> &
  Partial<Pick<HarnessMessage, "id" | "runId" | "createdAt">>;
export interface HarnessSourcePage {
  cwd: string;
  title: string;
  history: HarnessImportedMessage[];
  cursor: string | null;
}

export type {
  RecordStore as HarnessMetadata,
  RecordTransaction as HarnessMetadataTransaction,
  StoredRecord as HarnessRecord,
  RecordList as HarnessRecordList,
} from "../storage-records/contracts.js";
export type { ConversationHistory as HarnessHistory } from "../conversation-history/ports.js";

export interface HarnessAgentInfo {
  protocol?: HarnessProtocol;
  /** Complete model catalogue phase; absence means session discovery, while probe runtimes may report partial live info. */
  catalogPhase?: "initialize" | "session" | "probe";
  capabilities: HarnessCapabilities;
  models: HarnessModel[];
  currentModel: string | null;
  commands: string[];
  /** Effective context and output limits configured on native requests for this runtime/session. */
  contextPolicy?: HarnessContextPolicy;
}
export interface HarnessNativeSession {
  memoryChannel?: "dynamic" | "acp" | "http";
  id: string;
  cwd: string;
  /** Authenticated session discovery can supersede the startup catalog. */
  info?: HarnessAgentInfo;
}
export type HarnessAgentEmit = (event: HarnessAgentEvent) => Promise<void>;

export type HarnessAgentEvent =
  | { type: "activity" }
  | {
      type: "progress";
      id: string;
      activity: import("../../shared/harness/contracts.js").HarnessActivity;
      status: "running" | "complete" | "error";
      delta?: string;
      finalText?: string;
    }
  | { type: "text"; text: string; messageId?: string }
  | {
      type: "tool";
      toolKind?: HarnessToolKind;
      id: string;
      name: string;
      status: "running" | "complete" | "error";
      text?: string;
    }
  | { type: "permission"; id: string; title: string; options: Array<{ id: string; name: string; kind: string }> };
export interface HarnessPrompt {
  memoryLookup?: (query: string, view?: string, id?: string) => Promise<string>;
  projectId?: string;
  text: string;
  attachments: Array<HarnessAttachment & { path: string }>;
  visualEvidence?: readonly ImageEvidence[];
  /** Invoke after configuration and encoding, immediately before the native send. */
  beforeDispatch?: () => Promise<void>;
  model: string | null;
  effort: string | null;
  operationId: string;
  continuation?: true;
}
export type { ImageEvidence as HarnessVisualEvidence } from "../conversation-history/ports.js";
export interface ConversationMemoryTools {
  http(): Promise<HarnessApplicationPolicy["mcpServer"] | undefined>;
  message(params: Record<string, unknown>): Promise<unknown>;
}
export interface HarnessOpenOptions {
  memoryTools?: ConversationMemoryTools;
  memoryLookup?: boolean;
  permissionMode?: HarnessPermissionMode;
  model?: string | null;
  discoverModels?: boolean;
}

export type HarnessSteeringInput = Pick<HarnessPrompt, "text" | "attachments">;

export interface HarnessSteering {
  ready(): boolean;
  send(session: HarnessNativeSession, input: HarnessSteeringInput): Promise<void>;
}

export interface HarnessPromptResult {
  stopReason: "complete" | "cancelled";
  usage?: TokenCount;
  /** Optional resident native context observation from the latest model call (never cumulative turn billing). */
  context?: ContextOccupancyObservation;
}

export interface HarnessAgent {
  initialize(): Promise<HarnessAgentInfo>;
  create(cwd: string, options?: HarnessOpenOptions): Promise<HarnessNativeSession>;
  load(id: string, cwd: string, options?: HarnessOpenOptions): Promise<HarnessNativeSession>;
  prompt(
    session: HarnessNativeSession,
    input: HarnessPrompt,
    emit: (event: HarnessAgentEvent) => Promise<void>,
  ): Promise<HarnessPromptResult>;
  steering?: HarnessSteering;
  cancel(session: HarnessNativeSession): Promise<void>;
  respondPermission(id: string, optionId: string | null): Promise<void>;
  close(): Promise<void>;
}
export interface HarnessAgentFactory {
  create(
    runtime: HarnessRuntime,
    scope: {
      owner: string;
      scopeId: string;
      cwd: string;
      application?: HarnessApplicationPolicy;
      permissionMode?: HarnessPermissionMode;
      persistentConversation?: boolean;
      sharedCodex?: boolean;
    },
  ): Promise<HarnessAgent>;
}

/** Operator-owned application policy cannot be supplied by conversation input. */
export interface HarnessApplicationPolicy {
  instructions: string;
  scope?: import("../engines/application-tools/runtime-port.js").ApplicationRuntimeScope;
  nativeOutput?: boolean;
  toolNames?: readonly string[];
  /** Optional application readiness fence for adapters with asynchronous native tool discovery. */
  waitForToolDiscovery?(): Promise<void>;
  mcpServer: { type: "http"; name: string; url: string; headers: Array<{ name: string; value: string }> };
}
