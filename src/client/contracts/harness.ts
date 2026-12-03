import type { CreationSessionDomain, SessionControlView } from "./session-workspace.js";

export type HarnessCreationWorkspace = Pick<
  CreationSessionDomain,
  "key" | "workspaceGeneration" | "running" | "sending" | "controls" | "applyRuntimeSelection"
>;
/** Native transports and the composer share only this application-owned boundary. */
export interface HarnessBrowserBoundary {
  syncRoute(): void;
  rpc(method: string, params: Record<string, unknown>, next: () => Promise<unknown>): Promise<unknown>;
  available(): boolean;
  managed(): boolean;
  canSteer(turnId: string): boolean;
  context(): string;
  sessionModelContext(threadId: string): string | null;
  controls(view: SessionControlView): SessionControlView;
  applyPermission(sessionId: string, mode: string): Promise<boolean>;
  applyRuntime(sessionId: string, runtimeId: string): Promise<string>;
}

/** The composer owns the draft privacy selection; Harness consumes it when starting a session. */
export interface ComposerMemoryMode {
  selected(): boolean;
  sync(ready: boolean): void;
  startSelection(project: unknown): symbol | undefined;
  started(selection: symbol): void;
}
