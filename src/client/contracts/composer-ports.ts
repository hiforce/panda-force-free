import type { ComposerHistory } from "./repositories.js";
import type { SessionControlView } from "./session-workspace.js";
import type {
  Conversation,
  SessionSummary,
  EngineItem,
  EngineTurn,
  EngineModel,
  PermissionProfile,
  PermissionChoice,
  PermissionPolicy,
  GoalCommand,
  ApprovalRequest,
  RequestId,
} from "../../shared/engine/types.js";
import type { DataView } from "../../shared/data-view.js";
type View<T> = DataView<T>;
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
  loadModels: (options?: {
    force?: boolean;
    timeoutMs?: number;
    attempts?: number;
    retryDelayMs?: number;
  }) => Promise<boolean>;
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

export interface UploadsPort {
  bind: () => void;
  renderComposerAttachments: () => void;
  composerAttachmentsReady: () => boolean;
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

export interface ComposerInteractionsPort {
  bind: () => void;
}
