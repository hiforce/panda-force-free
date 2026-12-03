import type { EngineDriver, EngineEnvelope } from "../../shared/engine/contracts.js";
import type { RpcRequest } from "../../shared/rpc-types.js";
import type { SessionHistory } from "../conversation-history/ports.js";

export type { ReviewRecorder } from "../conversation/thread-hub.js";
export type { SessionHistory, SessionMetadata } from "../conversation-history/ports.js";

export interface EngineGoals {
  refresh(): void;
  emit(id: unknown): void;
  start(): void;
  stop(): void;
}
export interface EngineRecovery {
  onNotification(message: EngineEnvelope): void;
  onExplicitInput(id: unknown): number | undefined;
  onSubmitted(id: unknown, turnId: unknown, claim: number): void;
  reset(): void;
}
export interface InstalledEngine {
  driver: EngineDriver;
  request: RpcRequest;
  history: SessionHistory;
  goals: EngineGoals;
  recovery: EngineRecovery;
  recoverQueue(id: unknown): Promise<unknown>;
}
