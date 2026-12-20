import type { FilePreviewPort } from "./file-preview.js";
import type { DirectorySource } from "../../shared/engine/session-discovery.js";
import type { ClientRpc, TransportHandlers } from "./rpc.js";
import type { DataView } from "../../shared/data-view.js";
import type { SessionInspectorTab } from "./session-workspace.js";
import type { SessionActivity, ProductProject } from "../../shared/data-contracts.js";
import type {
  Conversation,
  SessionSummary,
  EngineError,
  EngineItem,
  EngineTurn,
  EngineModel,
  PermissionProfile,
  PermissionChoice,
  PermissionPolicy,
  GoalCommand,
  ApprovalRequest,
  RequestId,
  Timestamp,
  ProjectVisibility,
  ProjectAssignment,
  ProjectSnapshot,
} from "../../shared/engine/types.js";
import type { Translate } from "../../shared/i18n/messages.js";
import type { StateScope, StateStore } from "./ownership.js";
import type { StateOwner } from "./state-grants.js";
import type {
  DomLookup,
  I18nRuntime,
  ConfigurationReadiness,
  RenderBatch,
  RequestGate,
  WorkspacePreparation,
} from "./platform.js";
import type { ReviewModel } from "./state.js";
import type { SessionControlView } from "./session-workspace.js";
import type {
  DraftRepository,
  SessionRepository,
  ProjectionHandlers,
  ProjectionUpdates,
  ComposerHistory,
  ConversationRepository,
  SidebarRepository,
  PersistentConversationRepository,
} from "./repositories.js";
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
export interface BusinessProjects extends DirectorySource {
  directoryIndex: import("../../shared/engine/session-discovery.js").DirectoryIndex;
  apply(snapshot: unknown): void;
  load(): Promise<void>;
  refresh(): Promise<void>;
  sessions(): View<SessionSummary>[];
  projects(): View<ProductProject & { threads: SessionSummary[] }>[];
  get(id: string): View<ProductProject> | undefined;
  projectForSession(id: string): View<ProductProject> | undefined;
  assignment(id: string): View<ProjectAssignment> | undefined;
  sessionProject(id: string): {
    project: Pick<ProductProject, "id" | "name" | "code"> | null;
    projectReadMessage?: "common.loadingProjects" | "errors.couldNotLoadProjects";
  };
  confirmAssignment(id: string): void;
  readonly ready: boolean;
  readonly revision: number;
  workspace(projectId: string): Promise<{ path: string; state: "preparing" | "ready" }>;
  save(
    fields: Partial<ProductProject> & { members?: string[]; operationId?: string; revision?: number },
  ): Promise<ProductProject>;
  projectMembers(projectId?: string): Promise<import("../../shared/content-access.js").ProjectMemberOptions>;
  saveProjectMembers(
    projectId: string,
    revision: number,
    members: string[],
    ownerId?: string,
  ): Promise<import("../../shared/content-access.js").ProjectMemberOptions>;
  assign(projectId: string | null, sessionIds: readonly string[], revision?: number): Promise<ProjectSnapshot>;
  history(options?: {
    search?: string;
    directory?: string;
    cursor?: string;
  }): Promise<{ sessions: SessionSummary[]; nextCursor: string | null }>;
  pendingAssignments: Map<string, string>;
  discardHistorySession(id: string): void;
  readonly historyRevision: number;
  wasHistorySessionRemoved(id: string): boolean;
  sessionForMenu(id: string): View<SessionSummary> | undefined;
  finishAssignment(thread: View<SessionSummary>): Promise<void>;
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

export interface ApplicationProjectionsPort {
  bind: () => void;
}

export interface LocalizationPort {
  refreshLocalizedRuntime: () => void;
  bind: () => void;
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

export interface GoalsPort {
  submitGoalCommand: (
    thread: View<SessionSummary> | null,
    command: GoalCommand,
    options?: { preserveDraft?: boolean },
  ) => Promise<void>;
  loadGoal: (threadId: string) => Promise<void>;
  syncGoalDialogSession: () => void;
  syncGoalStatusSurface: (threadId?: string) => void;
  closeGoalDialog: () => void;
  clearGoal: (threadId: string) => void;
  applyGoalStatusEvent: (method: string, payload?: {}) => void;
  openGoalDialog: (threadId?: string, draft?: import("../../shared/engine/types.js").Goal | null) => void;
}

export interface ApprovalsPort {
  pendingInteraction: (id: string) => "approval" | "question" | null;
  pendingCard: (id: string) => HTMLElement | null;
  hasPendingApproval: (id: string) => boolean;
  restorePendingApprovals: () => void;
  approvalMenuController: {
    dispose(): void;
    toggle: (trigger: HTMLElement, menu: HTMLElement) => void;
    close: (restoreFocus?: boolean) => void;
    closeFor: (container: Element | null) => void;
  };
  refreshPendingApprovals: () => Promise<void>;
  onServerRequest: (req: ApprovalRequest, options?: { container?: HTMLElement | null }) => Promise<void>;
  clearApprovals: ({ removeCards }?: { removeCards?: boolean | undefined }) => void;
  resolveServerRequest: (requestId: RequestId) => void;
}

export interface ModelsPort {
  setModelPicker(open: () => void): void;
  applyRuntimeModel(
    sessionId: string,
    selection: import("../../shared/engine/runtime-selection.js").RuntimeSelection,
    runtime: import("../../shared/harness/contracts.js").HarnessRuntimeView,
  ): Promise<void>;
  sessionControlView: () => SessionControlView;
  applyModelSelection: (sessionId: string, model: string, effort: string) => void;
  applyPermissionSelection: (sessionId: string, mode: string) => void;
  loadPermissionProfiles: () => Promise<boolean>;
  renderContextUsage: () => void;
  applySessionSettings: (
    threadId: string,
    settings?: View<SessionSummary> | import("../../shared/engine/types.js").SessionSettings,
  ) => void;
  permissionThreadPolicy: () => PermissionPolicy;
  captureTurnModelReceipt(
    threadId: string | undefined,
    selection: Readonly<{ model: string; effort: string }>,
  ): (destination: string) => (() => void) | null;
  syncPermissionControl: () => void;
  openModelMenu: (view?: string, back?: (() => void) | null) => void;
  openPermissionMenu: (back?: (() => void) | null) => void;
  loadModels: (options?: { timeoutMs?: number; attempts?: number; retryDelayMs?: number }) => Promise<boolean>;
  loadModelsRaw: ({
    timeoutMs,
    attempts,
    retryDelayMs,
  }?: {
    timeoutMs?: number | undefined;
    attempts?: number | undefined;
    retryDelayMs?: number | undefined;
  }) => Promise<boolean>;
  loadPermissionProfilesRaw: () => Promise<boolean>;
  modelDisplay: (model: View<EngineModel> | undefined, stripPrefix?: boolean) => string;
  selectedModel: () => View<EngineModel> | undefined;
  reasoningLabel: (value: unknown) => string;
  selectedPermission: () => PermissionChoice;
  syncPermissionSettings: () => void;
  maybeNotifyTaskCompleted: (p: Record<string, unknown>) => void;
  closePermissionMenu: () => void;
  permissionTurnPolicy: (cwd: string) => PermissionPolicy;
  syncModelLabel: () => void;
  renderModelMenuMain: () => void;
  closeModelMenu: () => void;
  setPermissionMode: (mode: string) => void;
  setPermissionProfiles: (profiles?: readonly PermissionProfile[]) => void;
  setPermissionVisibility: (kind: string, enabled: boolean) => void;
  renderPermissionMenu: () => void;
  renderModels: () => void;
}

export interface ComposerPort {
  acceptCreationSubmission(
    scope: string,
    nextScope: string,
    prompt: string,
    materialIds: readonly string[],
    selections?: readonly import("../../shared/creation/contracts.js").CreationSkillSelection[],
  ): void;
  selectComposerSkill: (selection: import("../../shared/creation/contracts.js").CreationSkillSelection) => void;
  readComposerSkills: () => import("../../shared/creation/contracts.js").CreationSkillSelection[];
  renderComposerSkills: () => void;
  setPlanMode: (active: boolean) => void;
  setComposing: (value: unknown) => void;
  canQueuePrompt: () => boolean;
  syncQueueButton: () => void;
  saveComposerDraft: (scope?: string) => void;
  syncComposerSubmitState: () => void;
  persistComposerDraft: () => void;
  composerHistory: ComposerHistory;
  restoreComposerDraft: () => void;
  focusComposerInput: () => void;
  resizePrompt: () => void;
  syncTurnRuntime: (turn: View<EngineTurn> | undefined) => void;
  promptComposing: boolean;
  activeTurnId: () => string;
  getComposerDraft: (threadId?: string) => import("./repositories.js").ComposerDraft | undefined;
  setComposerDraft: (threadId: string, draft: import("./repositories.js").ComposerDraft) => void;
  loadComposerHistory: () => Promise<void>;
  setActiveTurnId: (turnId?: string) => void;
  clearComposerDraft: (
    threadId: string,
    skills?: readonly import("../../shared/creation/contracts.js").CreationSkillSelection[],
  ) => void;
}

export interface DetailsPort {
  bind: () => void;
  syncSummaryPanel: () => void;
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

export interface StartupPort {
  dispose: () => void;
  invalidateInitialLoad: () => void;
  loadInitial: (refreshAccount?: boolean) => Promise<void>;
  boot: () => Promise<void>;
  bind: () => void;
}

export interface ViewportPort {
  setConversationMode: (mode: "conversation" | "discovery") => void;
  bind: () => void;
  scrollBottom: ({ force }?: { force?: boolean | undefined }) => void;
  resetAutoScroll: () => void;
  syncConversationScrollSurface: () => void;
  scrollOpenedThreadToBottom: () => void;
  preserveReadingPosition: (render: () => void) => void;
  renderHistoryWhenIdle: (render: () => void) => Promise<void>;
}

export interface NoticesPort {
  getToastProject: () => string | null;
  addPersistentError: (value: unknown, { key }?: { key?: string }) => void;
  removePersistentError: (key: string) => void;
  toast: (
    text: string,
    duration?: number,
    action?: { label: string; project?: string; run: () => unknown } | null,
  ) => void;
  dismissToast: () => void;
  renderPersistentErrors: () => void;
}

export interface NavigationPort {
  bind: () => void;
  openThread: (id: string, fallbackSummary?: View<SessionSummary> | null, canAdopt?: () => boolean) => Promise<boolean>;
  startNewTask: ({
    saveCurrentDraft,
    projectId,
    keepRoute,
  }?: {
    saveCurrentDraft?: boolean | undefined;
    projectId?: string | null;
    keepRoute?: boolean;
  }) => void;
  threadNavigationGeneration: number;
  invalidateNavigation: () => number;
  rememberActiveThread: (id: string | null) => void;
  startupThreadAllowed: (id?: string | null) => boolean;
  restoreCachedStartup: (id: string | null, current: () => boolean) => Promise<void>;
}

export interface CommandsPort {
  submitGoalCommand: GoalsPort["submitGoalCommand"];
  submitNativeSlashCommand: (thread: View<SessionSummary> | null, command: string) => Promise<void>;
  parseGoalCommand: (text: string) => { command: string; objective: string } | null;
  parseNativeSlashCommand: (text: string) => string | null;
  parseLocalSlashCommand: (text: string) => string | null;
  handleLocalSlashCommand: (command: string) => void;
}

export interface SideTasksPort {
  renderSideTasks: () => void;
  flush: () => void;
  updateSideTasks: (item: View<EngineItem>) => void;
}

export interface TurnFramesPort {
  ensureTurnTimeline: (turnId: string, root?: HTMLElement) => HTMLElement;
}

export interface ConnectionPort {
  handle: (message: unknown) => void;
  setStatus: (kind: string, text?: string) => void;
  onDisrupted: () => void;
}

export interface TimelinePort {
  showEmpty: () => void;
  clearConversationRuntime: () => void;
  renderThread: (thread: View<SessionSummary> | null, loadMore?: number) => Promise<void>;
  renderTurn: (turn: View<EngineTurn>, root?: HTMLElement) => void;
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

export interface UploadsPort {
  bind: () => void;
  renderComposerAttachments: () => void;
  composerAttachmentsReady: () => boolean;
}

export interface UsagePort {
  renderUsage: () => void;
  loadUsage: () => Promise<void>;
  usagePageVisible: () => boolean;
  resetUsage: () => void;
  pauseUsageRefresh: () => void;
  showUsageDisconnected: () => void;
  applyPushedUsageLimits: (payload: unknown) => void;
}

export interface SettingsPort {
  bind: () => void;
  openSettings: (page?: string, options?: { route?: string }) => void;
  settingsRoutePage: (pathname?: string) => string | null;
  hideSettings: () => void;
  showSettings: (page?: string, { updateRoute }?: { updateRoute?: boolean | undefined }) => void;
  setSettingsPage: (page?: string, { updateRoute }?: { updateRoute?: boolean | undefined }) => void;
  filterSettingsNavigation: (query?: string) => void;
  closeSettings: () => void;
}

export interface AccountPort {
  bind: () => void;
  loadAccount: (refresh?: boolean) => Promise<void>;
  renderAccount: (account: import("../../shared/engine/types.js").PublicAccount | null) => void;
}

export interface ImagesPort {
  bind: () => void;
  openImageViewer: (source: string, title?: string, path?: string) => void;
  closeImageViewer: () => void;
}

export interface ClipboardPort {
  bind: () => void;
  copyUserMessage: (button: HTMLButtonElement) => Promise<void>;
  copyMessageText: (text: string) => Promise<void>;
}

export interface PanelsPort {
  openUtilityPanel: (kind: string) => void;
  dispose: () => void;
  setSummaryPanelOpen: (open: boolean) => void;
  closeFilesDialog: () => void;
  setSidePanelOpen: (open: boolean, reset?: boolean) => void;
  bind: () => void;
  openReviewPanel: (review?: View<ReviewModel> | null) => void;
  openFilesDialog: () => void;
  setSidePanelView: (view: string, title?: string) => void;
  openUsageSummary: () => void;
  navigateBrowser: (value: unknown, { push }?: { push?: boolean | undefined }) => boolean;
  browserState: {
    history: string[];
    index: number;
    loadTimer: ReturnType<typeof setTimeout> | null;
    loadRequest: number;
  };
  filePreview: FilePreviewPort;
  syncOverlayPanelMode: () => void;
  fitTerminal: () => void;
}

export interface BindingsPort {
  bind: () => void;
}

export interface DiagnosticsPort {
  bind: () => void;
}

export interface NotificationsPort {
  belongsToActiveThread: (p: Record<string, unknown>) => boolean;
  onNotification: (method: string, p: Record<string, unknown>) => void;
}

export interface SuggestionsPort {
  closeComposerAutocomplete: () => void;
  renderContextTray: () => void;
  updateComposerAutocomplete: () => void;
  moveComposerAutocomplete: (delta: number) => void;
  selectComposerAutocomplete: (index?: number) => void;
}

export interface SubmissionPort {
  submitPrompt: (
    event: { preventDefault(): void; submitter?: HTMLElement | null },
    questionAnswer?: { text: string; threadId: string } | null,
  ) => Promise<
    { sent: boolean; deliveryUncertain?: undefined } | { deliveryUncertain: boolean; sent?: undefined } | undefined
  >;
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

export interface SidebarLayoutPort {
  isSidebarOpen: () => boolean;
  bind: () => void;
  mobileSidebarEnabled: () => boolean;
  setSidebarOpen: (open: boolean, settings?: { temporary?: boolean }) => void;
  syncSidebarLayout: () => void;
  setSidebarSearchOpen: (open: boolean) => void;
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

export interface WorkspacePort {
  applySelectedProjectWorkspace: () => void;
  resetNewSessionWorkspace: () => void;
  bind: () => void;
  openFolderPicker: () => void;
  selectWorkbenchProject: (path: string) => Promise<void>;
  setProjectless: (refreshProfiles?: boolean) => void;
  syncProjectControl: () => void;
  renderHeader: () => void;
  prepareBusinessSession: (
    projectId: string | null,
  ) => Promise<{ path: string; state: "preparing" | "ready" } | undefined>;
  refreshComposerPlaceholder: () => void;
  setWorkspace: (path: string, refreshProfiles?: boolean) => void;
  useProjectless: () => void;
  folderBrowse: { path: string; parent: string | null; selected: string | null };
}

export interface RepositoriesPort {
  conversations: ConversationRepository;
  cachedSidebar: import("./repositories.js").SidebarSnapshot | null;
  pruneConversationCaches: () => undefined;
  cacheConversation: (thread: View<SessionSummary> | null) => void;
  sidebarCache: SidebarRepository;
  evictConversationMemory: (id: string) => void;
  persistentConversationCache: PersistentConversationRepository;
}

export interface InputSessionsPort {
  prepareInputSession: (input: {
    thread: View<SessionSummary> | null;
    cwd: string;
    model: string;
    policy: PermissionPolicy;
    projectId: string | null;
    generation: number;
    pending: { owner: string };
    token: symbol;
    resumeExisting?: boolean;
    onCreated?: (thread: View<Conversation>) => void;
  }) => Promise<View<Conversation>>;
  resumeActiveThread: (thread?: View<SessionSummary> | null) => Promise<{ thread: View<SessionSummary> } | null>;
}

export interface IdentityPort {
  claimOptimisticUser: (
    item: View<EngineItem>,
    root: HTMLElement,
    turnId: string,
    itemNotification?: boolean,
  ) => HTMLElement | null;
  consumeAcknowledgedSteering: (item: View<EngineItem>, root: HTMLElement, turnId: string) => boolean;
  observeLiveUserEcho: (item: View<EngineItem>, node: HTMLElement) => void;
  imageCwd: (item?: {}) => string;
  claimEquivalentUserMessage: (item: View<EngineItem>, root: HTMLElement, turnId: string) => HTMLElement | null;
  claimEquivalentAgentMessage: (item: View<EngineItem>, turnId: string) => HTMLElement | null;
  placeAgentMessage: (el: HTMLElement, item: View<EngineItem>, timeline: HTMLElement) => void;
}

export interface ProjectsPort {
  businessProjects: BusinessProjects;
}

export interface SidebarPort {
  openSessionMenu(id: string, trigger: HTMLElement): void;
  refreshSessionMenu(): void;
  dispose: () => void;
  bind: () => void;
  setProjectHidden: (project: string, hidden: boolean, expectedHiddenAt?: number) => Promise<ProjectVisibility>;
  toggleProjectPinned: (path: string) => void;
  isProjectPinned: (path: string) => boolean;
  renderThreads: () => void;
  loadProjectVisibility: () => Promise<unknown>;
  loadProjectVisibilityRaw: () => Promise<unknown>;
  applyProjectVisibility: (snapshot: View<ProjectVisibility>) => void;
}

export interface WorkbenchPort {
  workbench: {
    refresh: () => void;
    navigate: (path: string, { replace }?: { replace?: boolean | undefined }) => void;
    threadOpened: (id: string) => void;
    taskStarted: () => void;
    rememberProject: () => void;
    openSearch: () => void;
    keyboard: (event: KeyboardEvent) => boolean;
    readonly route: { page: string; id: string; projectId: string };
  };
}

export interface ComposerInteractionsPort {
  bind: () => void;
}
