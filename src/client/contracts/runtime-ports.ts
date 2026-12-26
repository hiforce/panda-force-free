import type { DraftRepository, SessionRepository, ProjectionHandlers, ProjectionUpdates } from "./repositories.js";
import type { SessionControlView } from "./session-workspace.js";
import type {
  DomLookup,
  I18nRuntime,
  ConfigurationReadiness,
  RenderBatch,
  RequestGate,
  WorkspacePreparation,
} from "./platform.js";
import type { StateOwner } from "./state-grants.js";
import type { StateScope, StateStore } from "./ownership.js";
import type { Translate } from "../../shared/i18n/messages.js";
import type { SessionSummary, EngineItem, EngineTurn, RequestId } from "../../shared/engine/types.js";
import type { DataView } from "../../shared/data-view.js";
import type { ClientRpc, TransportHandlers } from "./rpc.js";
type View<T> = DataView<T>;
export interface ConnectionPort {
  handle: (message: unknown) => void;
  setStatus: (kind: string, text?: string) => void;
  onDisrupted: () => void;
}

export interface TransportPort {
  attachHarness: (boundary: import("./harness.js").HarnessBrowserBoundary) => void;
  syncHarnessRoute: () => void;
  harnessControls: (view: SessionControlView) => SessionControlView;
  applyHarnessPermission: (sessionId: string, mode: string) => Promise<boolean>;
  applyHarnessRuntime: (sessionId: string, runtimeId: string) => Promise<string>;
  harnessAvailable: () => boolean;
  harnessManaged: () => boolean;
  canSteerTurn: (turnId: string) => boolean;
  harnessContext: () => string;
  sessionModelContext: (threadId: string) => string | null;
  connect: () => void;
  rpc: ClientRpc;
  postBridge: (path: string, payload: unknown, signal?: AbortSignal) => Promise<unknown>;
  respondToEngine: (requestId: RequestId, result?: unknown, error?: unknown) => Promise<unknown>;
  clearTransportReconnectTimer: () => void;
  resetReconnectBackoff: () => void;
  attach: (handlers: TransportHandlers) => void;
}

export interface EnvironmentPort {
  drafts: DraftRepository;
  identityKey: string | undefined;
  sessions: SessionRepository;
  i18n: I18nRuntime & { bindings: { refresh(): void } };
  $: DomLookup;
  t: Translate;
  configurationReadiness: ConfigurationReadiness;
  viewUpdates: ProjectionUpdates;
  attachProjectionUpdates: (handlers: ProjectionHandlers) => void;
  renderBatch: RenderBatch;
  selection: RequestGate;
  stateDomains: StateStore;
  stateFor: <O extends StateOwner>(owner: O) => StateScope<O>;
  escapeHtml: (value?: unknown) => string;
  shortPath: (path?: string) => string;
  workspacePreparation: WorkspacePreparation;
  titleOf: (thread: View<SessionSummary>) => string;
}

export interface DeliveryPort {
  pendingMessages: () => readonly View<EngineItem>[];
  confirmMessage: (message: View<EngineItem>) => void;
  isSending: (owner: string) => boolean;
  lock: (owner: string, token: symbol) => void;
  lockIfFree: (owner: string, token: symbol) => void;
  nextMessageId: (prefix: string) => string;
  track: (message: EngineItem) => void;
  hasMessage: (id: string) => boolean;
  trackTurnStart: (clientId: string, threadId: string, confirm: (() => void) | null) => void;
  settleTurnStart: (clientId: string, threadId: string, accepted?: boolean) => void;
  discardTurnStart: (threadId: string) => void;
  renderPendingUserMessages: () => void;
  pendingMessageOwner: () => string;
  releasePromptSubmission: (token?: symbol) => void;
  setPendingMessageDelivery: (id: string, delivery: string) => void;
}

export interface SynchronizationPort {
  stopSynchronization: () => void;
  resetActiveThreadSync: () => void;
  noteActiveStream: () => void;
  scheduleActiveThreadSync: (delay: number) => void;
  threadListHasFreshData: boolean;
  ACTIVE_THREAD_SYNC_IDLE_MS: number;
  applyThreadSummaries: (threads: readonly View<SessionSummary>[]) => void;
  scheduleThreadListRefresh: (delay?: number) => void;
  refreshThreadList: () => Promise<void>;
  refreshThreadsSoon: () => void;
  resumeSessionSync: (focusOnly?: boolean, surfaceChange?: boolean) => void;
  syncTurnSnapshot: (turn: View<EngineTurn> | undefined, threadId?: string) => boolean;
}
