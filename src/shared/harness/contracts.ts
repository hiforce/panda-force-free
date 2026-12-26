import type { TokenUsage } from "../engine/types.js";
import type {
  HarnessConnectionSource,
  HarnessKind,
  HarnessModelConnectorProtocol,
  HarnessPermissionMode,
  HarnessPresentationMetadata,
  HarnessProtocol,
} from "./descriptor.js";
export {
  BUILTIN_HARNESS_KINDS,
  HARNESS_CONNECTION_SOURCES,
  HARNESS_GLYPHS,
  HARNESS_KIND_PATTERN,
  HARNESS_MODEL_CONNECTOR_PROTOCOLS,
  HARNESS_PERMISSION_MESSAGE_IDS,
  HARNESS_PERMISSION_MODES,
  HARNESS_PROTOCOLS,
  isHarnessConnectionSource,
  isHarnessGlyph,
  isHarnessKind,
  isHarnessModelConnectorProtocol,
  isHarnessPermissionMessageId,
  isHarnessPermissionMode,
  isHarnessProtocol,
  parseHarnessProviderDescriptor,
  type BuiltinHarnessKind,
  type HarnessConnectionSource,
  type HarnessCreationDescriptor,
  type HarnessGlyph,
  type HarnessKind,
  type HarnessModelConnectorProtocol,
  type HarnessNativeImageDescriptor,
  type HarnessPermissionMessageId,
  type HarnessPermissionMode,
  type HarnessPermissionPresentation,
  type HarnessPresentationMetadata,
  type HarnessProtocol,
  type HarnessProviderDescriptor,
} from "./descriptor.js";

/** Runtime instances are deployment identities; conversations and model choices have separate lifetimes. */
export type HarnessDeployment = "local" | "container" | "remote";
export type HarnessStatus = "unknown" | "connecting" | "ready" | "stale" | "authentication" | "unavailable";
export interface HarnessRuntime {
  id: string;
  name: string;
  kind: HarnessKind;
  profileId: string;
  modelConnectorId?: string;
  modelConnectorScope?: string;
  enabled: boolean;
  botEnabled?: boolean;
  /** Operator choices restrict, but cannot grant missing adapter capabilities. */
  creationEnabled?: boolean;
  creationImageUnderstanding?: boolean;
  archivedAt?: number;
  revision: number;
  defaultModel: string | null;
  defaultEffort: string | null;
  access: "administrators" | "members";
  createdAt: number;
  updatedAt: number;
}
export interface HarnessModel {
  imageInput?: boolean;
  creationTools?: boolean;
  id: string;
  name: string;
  isDefault?: boolean;
  defaultEffort?: string | null;
  efforts: Array<{ id: string; name: string }>;
  contextTokens?: number;
  maxOutputTokens?: number;
}
export interface HarnessCapabilities {
  text: boolean;
  imageInput: boolean;
  fileInput: boolean;
  tools: boolean;
  permissions: boolean;
  permissionModes?: HarnessPermissionMode[];
  load: boolean;
  models: boolean;
  imageGeneration: "unknown" | "verified";
}
export interface HarnessRuntimeView extends HarnessRuntime {
  botSupported?: boolean;
  creationSupported?: boolean;
  creationCapabilities?: import("../creation/media-executors.js").HarnessCreationCapabilities;
  deployment: HarnessDeployment;
  connectionSource?: HarnessConnectionSource;
  presentation?: HarnessPresentationMetadata;
  status: HarnessStatus;
  lastVerifiedAt?: number;
  lastFailedAt?: number;
  isDefault: boolean;
  models: HarnessModel[];
  capabilities: HarnessCapabilities | null;
  protocol?: HarnessProtocol;
  error?: HarnessErrorCode;
}
export interface HarnessModelConnection {
  id: string;
  name: string;
  model: string;
  protocol: HarnessModelConnectorProtocol;
}
export interface HarnessProfileView {
  id: string;
  name: string;
  kind: HarnessKind;
  deployment: HarnessDeployment;
  connectionSource?: HarnessConnectionSource;
  presentation?: HarnessPresentationMetadata;
  modelConnectorProtocol?: HarnessModelConnection["protocol"];
  creationSupported?: boolean;
  creationDefaultEnabled?: boolean;
}
export interface HarnessCatalog {
  revision: number;
  defaultRuntimeId: string;
  runtimes: HarnessRuntimeView[];
  profiles: HarnessProfileView[];
  modelConnections?: HarnessModelConnection[];
  canManage: boolean;
  creationScope?: string;
}
export interface HarnessPingResult {
  requestId: string;
  runtimeId: string;
  status: "complete" | "error" | "uncertain";
  reply: string;
  model: string | null;
  elapsedMs: number;
  error?: HarnessErrorCode;
}
export interface HarnessAttachment {
  id: string;
  name: string;
  kind: "image" | "file";
  mimeType: string;
  bytes: number;
  checksum?: string;
  url?: string;
}
export type HarnessPlanStep = { step: string; status: "pending" | "inProgress" | "completed" };

/** Runtime-neutral progress shown in the conversation timeline. */
export type HarnessActivity =
  | { kind: "reasoning" }
  | { kind: "commentary" }
  | { kind: "plan"; steps: HarnessPlanStep[] }
  | { kind: "command"; command: string; exitCode?: number }
  | { kind: "files"; paths: string[] }
  | { kind: "tool"; name: string; server?: string };

export type HarnessToolKind = "read" | "search" | "execute" | "edit";

export interface HarnessMessage {
  id: string;
  seq: number;
  runId: string;
  role: "user" | "assistant" | "tool";
  clientId?: string;
  steered?: true;
  replySeq?: number;
  replyPart?: string;
  activity?: HarnessActivity;
  toolKind?: HarnessToolKind;
  runtimeId: string;
  model: string | null;
  text: string;
  attachments: HarnessAttachment[];
  status: "running" | "complete" | "cancelled" | "error" | "uncertain";
  createdAt: number;
  error?: HarnessErrorCode;
  sourceTimestampKnown?: boolean;
}
export interface HarnessConversation {
  id: string;
  owner: string;
  projectId: string | null;
  cwd: string;
  title: string;
  runtimeId: string;
  permissionMode?: HarnessPermissionMode;
  memoryPrivate?: true;
  revision: number;
  lastSeq: number;
  historyBytes: number;
  activeRunId: string | null;
  createdAt: number;
  updatedAt: number;
  archivedAt: number | null;
}
export interface HarnessBinding {
  runtimeId: string;
  nativeSessionId: string;
  scopeId: string;
  synchronizedSeq: number;
  configurationRevision: number;
}
export type HarnessRunStatus =
  "prepared" | "dispatching" | "running" | "complete" | "cancelled" | "error" | "uncertain";
export interface HarnessRun {
  id: string;
  conversationId: string;
  owner: string;
  requestId: string;
  requestDigest: string;
  runtimeId: string;
  model: string | null;
  effort: string | null;
  permissionMode?: HarnessPermissionMode;
  status: HarnessRunStatus;
  thinking?: boolean;
  epoch: string;
  leaseUntil: number;
  userMessageId: string;
  assistantMessageId: string;
  createdAt: number;
  updatedAt: number;
  error?: HarnessErrorCode;
}
export type HarnessHistoryEvent = (
  | { type: "message"; seq: number; message: HarnessMessage }
  | { type: "text"; seq: number; messageId: string; text: string; replyPart?: string; activity?: HarnessActivity }
  | {
      type: "status";
      seq: number;
      messageId: string;
      status: HarnessMessage["status"];
      messageRole?: "assistant" | "tool";
      error?: HarnessErrorCode;
      activity?: HarnessActivity;
    }
) & { runtimeId?: string; runId?: string };
export interface HarnessConversationSnapshot {
  conversation: Omit<HarnessConversation, "owner" | "historyBytes">;
  messages: HarnessMessage[];
  run: Pick<
    HarnessRun,
    "id" | "status" | "runtimeId" | "model" | "effort" | "thinking" | "error" | "createdAt" | "updatedAt"
  > | null;
  runtime: HarnessRuntimeView | null;
  canSteer?: boolean;
  tokenUsage?: TokenUsage;
  cursor: string;
  history: { beforeBytes: number; hasEarlier: boolean; nextCursor?: string | null };
}
export type HarnessErrorCode =
  | "budget"
  | "invalidInput"
  | "notFound"
  | "forbidden"
  | "conflict"
  | "creationRequestConflict"
  | "creationAccountChanged"
  | "busy"
  | "runtimeInstallFailed"
  | "unavailable"
  | "authentication"
  | "capabilityUnavailable"
  | "workspaceUnavailable"
  | "contextTooLarge"
  | "deliveryUncertain"
  | "leaseLost"
  | "invalidProtocol"
  | "timeout"
  | "historyCorrupt";
export class HarnessError extends Error {
  constructor(
    public readonly code: HarnessErrorCode,
    public readonly status = 400,
  ) {
    super(code);
  }
}

export interface HarnessPermission {
  id: string;
  title: string;
  options: Array<{ id: string; name: string; kind: string }>;
}
export interface HarnessHistoryQuery {
  from: number;
  to: number;
  query?: string;
  cursor?: { indexOffset: number; afterSeq?: number };
  limit?: number;
}
export interface HarnessHistoryMatch {
  seq: number;
  timestamp: string;
  type: string;
  messageId: string;
  runtimeId?: string;
  runId?: string;
  text: string;
  truncated: boolean;
}
export interface HarnessHistoryPage {
  records: HarnessHistoryMatch[];
  cursor: { indexOffset: number; afterSeq?: number } | null;
  complete: boolean;
}

export class HarnessPromptError extends HarnessError {
  static beforeDispatch(error: unknown, status?: number) {
    if (error instanceof HarnessPromptError && error.dispatched) return error;
    return error instanceof HarnessError
      ? new HarnessPromptError(error.code, false, status ?? error.status)
      : new HarnessPromptError("unavailable", false, status ?? 503);
  }
  constructor(
    code: HarnessErrorCode,
    readonly dispatched: boolean,
    status = 503,
  ) {
    super(code, status);
  }
}

/** A confirmed pre-dispatch failure is safe to report as rejected even if a send was being prepared. */
export function harnessPromptFailure(error: unknown, started: boolean) {
  const uncertain = error instanceof HarnessPromptError ? error.dispatched : started;
  const code: HarnessErrorCode =
    error instanceof HarnessError ? error.code : uncertain ? "deliveryUncertain" : "unavailable";
  return { uncertain, code };
}
