import type { ConversationRepository, SidebarRepository, PersistentConversationRepository } from "./repositories.js";
import type {
  SessionSummary,
  ProjectVisibility,
  ProjectAssignment,
  ProjectSnapshot,
} from "../../shared/engine/types.js";
import type { ProductProject } from "../../shared/data-contracts.js";
import type { DataView } from "../../shared/data-view.js";
import type { DirectorySource } from "../../shared/engine/session-discovery.js";
type View<T> = DataView<T>;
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
export interface SidebarLayoutPort {
  isSidebarOpen: () => boolean;
  bind: () => void;
  mobileSidebarEnabled: () => boolean;
  setSidebarOpen: (open: boolean, settings?: { temporary?: boolean }) => void;
  syncSidebarLayout: () => void;
  setSidebarSearchOpen: (open: boolean) => void;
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
