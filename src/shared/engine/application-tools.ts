import type { EngineQuestion } from "./questions.js";
import type { TokenUsage } from "./types.js";

export type ApplicationVisibleEvent =
  | { kind: "message"; id: string; text: string; complete: boolean; phase?: "commentary" | "final_answer" }
  | { kind: "usage"; usage: TokenUsage }
  | {
      kind: "activity";
      id: string;
      operation: "nativeWork" | "nativeWrite";
      status: "running" | "completed" | "failed";
    };

export interface ApplicationToolDefinition {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}
export interface ApplicationRunScope {
  sessionId: string;
  runId: string;
  /** Durable server-side session binding generation when backed by a persistent Harness binding. */
  bindingId?: string;
}
export interface ApplicationToolCall extends ApplicationRunScope {
  callId: string;
  name: string;
  arguments: unknown;
}
export interface ApplicationToolResult {
  success: boolean;
  text: string;
  images?: readonly string[];
}
export type ApplicationQuestionAnswers = Record<string, { answers: string[] }>;
export interface ApplicationRunCallbacks {
  signal: AbortSignal;
  directory?: { readonly path: string; verify(): Promise<void> };
  nativeFiles?(read: (filename: string) => Promise<Buffer>): void;
  session?(sessionId: string, bindingId?: string): void | Promise<void>;
  started(scope: ApplicationRunScope): void | Promise<void>;
  call(value: ApplicationToolCall): Promise<ApplicationToolResult>;
  question?(scope: ApplicationRunScope, questions: readonly EngineQuestion[]): Promise<ApplicationQuestionAnswers>;
  message?(text: string): void | Promise<void>;
  event?(event: ApplicationVisibleEvent): void | Promise<void>;
  control?(control: {
    steer(prompt: string): Promise<void>;
  }): { poll(): Promise<void> } | void | Promise<{ poll(): Promise<void> } | void>;
}
export interface ApplicationEngineTarget {
  readonly runtimeId: string;
  readonly persistentSession: boolean;
}
export type ApplicationLegacySessionResolution = "resume" | "startFresh";
export interface ApplicationLegacySessionClaimOptions {
  /** Only callers starting a new run (never deletion) may start fresh when a legacy record has no durable binding. */
  readonly allowStartFresh?: boolean;
}
export interface ApplicationSessionForgetOptions {
  /** Stable logical cleanup ID enabling crash-safe durable deletion receipts across retries and restarts. */
  readonly cleanupId?: string;
  /** Expected durable generation. Null forbids adopting an existing binding without this operation's receipt. */
  readonly bindingId?: string | null;
  /** Allow one-time legacy Codex backfill only when the cleanup record comes from trusted server storage. */
  readonly allowLegacyBackfill?: boolean;
  /** Active worker attempt lease token for cross-process takeover coordination. */
  readonly lease?: string;
  /** Epoch ms when the active worker attempt lease expires. */
  readonly leaseUntil?: number;
}
export type ApplicationSessionDeleteReceiptStatus = "missing" | "pending" | "confirmed" | "settled" | "conflict";

export interface ApplicationToolEngine {
  readonly id: string;
  readonly persistentSession?: boolean;
  /** True when forget(sessionId, { cleanupId }) is explicitly idempotent and safe to replay on takeover/retry. */
  readonly idempotentForget?: boolean;
  /** Resolve the concrete runtime and persistent-session capability before deciding whether to resume an existing session. */
  resolveTarget?(): Promise<ApplicationEngineTarget>;
  /** One-time server-side claim for a pre-existing legacy session verified against trusted business storage. */
  claimLegacySession?(
    sessionId: string,
    options?: ApplicationLegacySessionClaimOptions,
  ): Promise<ApplicationLegacySessionResolution>;
  /** Optional provider check confirming whether a session is still present or already absent without replaying delete. */
  verifySessionAbsent?(sessionId: string, options?: { readonly cleanupId?: string }): Promise<"present" | "absent">;
  /** Verify whether a durable deletion receipt for (owner, sessionId, runtimeId, purpose, cleanupId[, bindingId]) is confirmed/settled. */
  inspectForgetReceipt?(
    sessionId: string,
    cleanupId: string,
    bindingId?: string,
  ): Promise<ApplicationSessionDeleteReceiptStatus>;
  /** Delete an application-owned engine conversation without touching shared engine credentials or state. */
  forget?(sessionId: string, options?: ApplicationSessionForgetOptions): Promise<void>;
  /** Acknowledge that the caller's durable queue has settled a confirmed deletion receipt. */
  acknowledgeForget?(sessionId: string, cleanupId: string): Promise<void>;
  run(
    input: {
      sessionId?: string;
      /** Expected durable session binding generation when resuming an existing persistent session. */
      bindingId?: string;
      persistent?: boolean;
      projectId?: string;
      prompt: string;
      instructions: string;
      tools: readonly ApplicationToolDefinition[];
    },
    callbacks: ApplicationRunCallbacks,
  ): Promise<ApplicationRunScope & { status: "completed" | "failed" | "interrupted"; failure?: ApplicationRunFailure }>;
}

export type ApplicationRunFailure = "rateLimited" | "authentication" | "unavailable" | "failed";
