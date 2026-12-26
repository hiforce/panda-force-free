import type { ReviewModel } from "./state.js";
import type {
  Conversation,
  SessionSummary,
  EngineError,
  EngineItem,
  EngineTurn,
  Timestamp,
} from "../../shared/engine/types.js";
import type { SessionActivity } from "../../shared/data-contracts.js";
import type { SessionInspectorTab } from "./session-workspace.js";
import type { DataView } from "../../shared/data-view.js";
type View<T> = DataView<T>;
export interface SessionRuntime {
  get(
    id?: string,
  ):
    | { turn?: { id: string; status: string; historyTailId?: string }; error?: { message: string; turnId?: string } }
    | undefined;
  latestStatus(thread: View<SessionSummary> | null, history?: View<SessionSummary> | null): string;
  activeTurnId(thread: View<SessionSummary> | null): string;
  acceptsTurn(id: string, turnId?: string): boolean;
  update(id: string, change?: SessionActivity): boolean;
  observeTurn(id: string, turn?: View<EngineTurn>, historyTailId?: string): void;
  rememberError(id: string, error: { message: string; turnId?: string }): void;
  clearError(id: string): void;
  remove(id: string): boolean;
  clear(): void;
}
export interface ReviewController {
  diffForTurn(turnId: string): View<ReviewModel> | null;
  recordTurnReview(turnId: string, raw: string, source?: string): View<ReviewModel> | null;
  syncTurnReviewFromItems(turnId: string): void;
  renderChanges(): void;
  resetReviewState(): void;
  flush(turnId?: string): void;
}
export interface ActivityRenderer {
  ensureActivity(turnId: string, root: HTMLElement, itemId: string, standalone?: boolean): HTMLElement;
  activityItemId(item: View<EngineItem>): string;
  updateActivitySummary(activity: HTMLElement | null): void;
  addActivity(item: View<EngineItem>, activity: HTMLElement, id?: string): void;
  flush(): void;
}

export interface HistoryPort {
  syncConversationLoadingSurface: (loading: boolean) => void;
  readConversation: (
    id: string,
    previous: View<SessionSummary> | null,
    { limit, getCurrent }?: { limit?: number; getCurrent?: () => View<SessionSummary> | null },
  ) => Promise<View<Conversation>>;
  BACKGROUND_CONVERSATION_HISTORY_LIMIT: number;
  INITIAL_CONVERSATION_HISTORY_LIMIT: number;
  conversationItemCount: (thread: View<SessionSummary> | null) => number;
  prefetchEarlierConversation: (thread: View<SessionSummary> | null, navigationId: number) => Promise<void>;
  loadEarlierConversation: (thread: View<SessionSummary> | null) => Promise<View<SessionSummary> | undefined>;
  resyncActiveConversation: () => Promise<boolean>;
}

export interface QueuePort {
  bind: () => void;
  renderMessageQueue: () => void;
  refreshMessageQueue: (threadId?: string) => Promise<void>;
  queuePrompt: () => Promise<void>;
  settleQueuedMessage: (item: View<EngineItem>, turnId: string | undefined, threadId?: string) => void;
}

export interface SessionStatusProjection {
  sessionStatusError(thread: View<SessionSummary> | null): EngineError | null;
  sessionHasActiveLatestTurn(thread: View<SessionSummary> | null): boolean;
  sessionHasSuccessfulLatestTurn(thread: View<SessionSummary>): boolean;
  deriveSessionStatus: StatusPort["deriveSessionStatus"];
  errorMessage(value: unknown): string;
  errorStatus: StatusPort["errorStatus"];
  summaryStatusError(thread: View<SessionSummary>): View<SessionSummary["error"] | SessionSummary["status"]> | null;
}

export interface StatusPort {
  deriveSessionStatus: (
    thread?: View<SessionSummary> | null,
  ) => { state: string; label: string; detail: string; icon: string } | null;
  syncSessionStatusSurface: () => void;
  syncThreadErrorSurface: (threadId?: string) => void;
  sessionRuntime: SessionRuntime;
  updateThreadListActivity: (
    threadId: string,
    { status, turnId, turnStatus, completed, timestamp }?: import("../../shared/data-contracts.js").SessionActivity,
  ) => boolean | undefined;
  syncThreadErrorsFromTurns: (threadId: string, turns?: readonly View<EngineTurn>[]) => void;
  refreshThreadRowMetadata: () => void;
  rememberSummaryErrors: (threads: readonly View<SessionSummary>[]) => View<SessionSummary>[];
  updateThreadRowMeta: (row: HTMLElement, thread: View<SessionSummary> | null, meta?: HTMLElement | null) => void;
  errorStatus: (status: unknown) => boolean;
  rememberThreadError: (threadId: string, value: unknown, turnId?: string) => void;
  clearThreadError: (threadId: string) => void;
}

export interface SessionWorkspacePort {
  isOpen: () => boolean;
  setOpen: (open: boolean, settings?: { temporary?: boolean }) => void;
  openSettings: (kind: "model" | "permissions") => void;
  bind: () => void;
  refresh: () => void;
  open: (tab?: SessionInspectorTab) => void;
  close: () => void;
  openUsage: () => void;
}

export type TurnTiming = Pick<EngineTurn, "startedAt" | "completedAt" | "startedAtMs" | "completedAtMs" | "durationMs">;

export interface TimingPort {
  timestampSeconds: (value: unknown) => number | null;
  syncWorkedForDivider: (turnId: string, durationMs?: number | null) => void;
  recordTurnTiming: (turnId: string, turn?: TurnTiming) => void;
  turnDurationMs: (turn?: TurnTiming) => number | undefined;
  setMessageTime: (el: HTMLElement, timestamp: Timestamp | undefined, label: string) => void;
}

export interface TurnFramesPort {
  ensureTurnTimeline: (turnId: string, root?: HTMLElement) => HTMLElement;
}

export interface TimelinePort {
  showEmpty: () => void;
  clearConversationRuntime: () => void;
  renderThread: (thread: View<SessionSummary> | null, loadMore?: number) => Promise<void>;
  renderTurn: (turn: View<EngineTurn>, root?: HTMLElement) => void;
}

export interface ReviewPort {
  diffForTurn: (turnId: string) => View<ReviewModel> | null;
  renderChanges: () => void;
  resetReviewState: () => void;
  reviewController: ReviewController;
  syncTurnReviewFromItems: (turnId: string) => void;
  recordTurnReview: (turnId: string, raw: string, source?: string) => View<ReviewModel> | null;
}

export interface ActivityPort {
  setApprovalWaiting: (group: HTMLElement, itemId: string, waiting: boolean) => void;
  ensureActivity: (turnId: string, root: HTMLElement, itemId: string, standalone?: boolean) => HTMLElement;
  activityRenderer: ActivityRenderer;
  activityItemId: (item: View<EngineItem>) => string;
  updateActivitySummary: (activity: HTMLElement | null) => void;
  addActivity: (item: View<EngineItem>, activity: HTMLElement, id?: string) => void;
}

export interface MessagesPort {
  appendAssistantDelta: (params: {
    itemId: string;
    turnId: string;
    delta: string;
    pandaReceivedAt?: string | number;
  }) => void;
  releaseItem: (node: HTMLElement) => void;
  upsertItem: (
    item: View<EngineItem>,
    turnId: string,
    root?: HTMLElement,
    live?: boolean,
    itemNotification?: boolean,
  ) => void;
}
