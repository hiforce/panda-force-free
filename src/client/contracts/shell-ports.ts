import type { ReviewModel } from "./state.js";
import type { SessionSummary, EngineItem } from "../../shared/engine/types.js";
import type { DataView } from "../../shared/data-view.js";
import type { FilePreviewPort } from "./file-preview.js";
type View<T> = DataView<T>;
export interface ApplicationProjectionsPort {
  bind: () => void;
}

export interface LocalizationPort {
  refreshLocalizedRuntime: () => void;
  bind: () => void;
}

export interface DetailsPort {
  bind: () => void;
  syncSummaryPanel: () => void;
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
