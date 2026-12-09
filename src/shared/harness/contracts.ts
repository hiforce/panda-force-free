import type { TokenUsage } from "../engine/types.js";

/** Runtime instances are deployment identities; conversations and model choices have separate lifetimes. */
export type HarnessKind =
  "codex" | "grok-build" | "zcode" | "antigravity" | "claude-code" | "minimax-code" | "qwen-code";
export type HarnessDeployment = "local" | "container" | "remote";
export type HarnessConnectionSource = "host" | "process" | "remote";
export type HarnessStatus = "unknown" | "connecting" | "ready" | "authentication" | "unavailable";
export type HarnessProtocol = "codex-app-server/model-list" | "acp/1" | "zcode-app-server/session-workspace";
export const HARNESS_PERMISSION_MODES = [
  "ask",
  "accept-edits",
  "plan",
  "always-approve",
  "deny-unapproved",
  "full-access",
] as const;
export type HarnessPermissionMode = (typeof HARNESS_PERMISSION_MODES)[number];
export function isHarnessPermissionMode(value: unknown): value is HarnessPermissionMode {
  return typeof value === "string" && (HARNESS_PERMISSION_MODES as readonly string[]).includes(value);
}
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
  id: string;
  name: string;
  isDefault?: boolean;
  defaultEffort?: string | null;
  efforts: Array<{ id: string; name: string }>;
  contextTokens?: number;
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
  status: HarnessStatus;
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
  protocol: "responses" | "chat-completions";
}
export interface HarnessProfileView {
  id: string;
  name: string;
  kind: HarnessKind;
  deployment: HarnessDeployment;
  connectionSource?: HarnessConnectionSource;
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
/** Runtime-neutral progress shown in the conversation timeline. */
export type HarnessActivity =
  | { kind: "reasoning" }
  | { kind: "commentary" }
  | { kind: "command"; command: string; exitCode?: number }
  | { kind: "files"; paths: string[] }
  | { kind: "tool"; name: string; server?: string };

export interface HarnessMessage {
  id: string;
  seq: number;
  runId: string;
  role: "user" | "assistant" | "tool";
  clientId?: string;
  steered?: true;
  replySeq?: number;
  activity?: HarnessActivity;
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
  | { type: "text"; seq: number; messageId: string; text: string; activity?: HarnessActivity }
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
  | "invalidInput"
  | "notFound"
  | "forbidden"
  | "conflict"
  | "creationRequestConflict"
  | "creationAccountChanged"
  | "busy"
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
  constructor(
    code: HarnessErrorCode,
    readonly dispatched: boolean,
    status = 503,
  ) {
    super(code, status);
  }
}
