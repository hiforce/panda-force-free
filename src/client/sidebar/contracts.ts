import type { DataView } from "../../shared/data-view.js";
import type { ProjectVisibility, SessionSummary } from "../../shared/engine/types.js";
import type { Translate } from "../../shared/i18n/messages.js";
import type { StateReader } from "../contracts/ownership.js";
import type {
  BusinessProjects,
  CommandsPort,
  EnvironmentPort,
  NavigationPort,
  NoticesPort,
  SidebarLayoutPort,
  StatusPort,
  WorkspacePort,
} from "../contracts/features.js";
import type { SessionRepository } from "../contracts/repositories.js";

export type SidebarSession = DataView<SessionSummary>;
export type SidebarState = StateReader<"sidebar">;
export type SidebarVisibility = DataView<ProjectVisibility>;

type SidebarCatalog = Pick<
  BusinessProjects,
  | "assignment"
  | "directoryIndex"
  | "discardHistorySession"
  | "get"
  | "history"
  | "historyRevision"
  | "projectForSession"
  | "projects"
  | "ready"
  | "revision"
  | "sessionForMenu"
  | "sessions"
  | "wasHistorySessionRemoved"
>;

export type SidebarWorkspace = Pick<WorkspacePort, "setProjectless" | "setWorkspace"> &
  Partial<Pick<WorkspacePort, "selectWorkbenchProject" | "useProjectless">>;

export interface SidebarNavigation extends Pick<NavigationPort, "openThread" | "startNewTask"> {
  associateProject?(id: string): unknown;
}

export interface SidebarCommands extends Pick<CommandsPort, "submitNativeSlashCommand"> {
  deleteSession(id: string): Promise<unknown>;
  cleanupDeletedSession(id: string): void;
  removeCachedConversation(id: string): Promise<unknown>;
  refreshThreadList(): Promise<void>;
}

export interface SidebarOptions {
  state: SidebarState;
  sessions: Pick<SessionRepository, "removeSummary">;
  t: Translate;
  catalog?: SidebarCatalog | null;
  display: Pick<EnvironmentPort, "escapeHtml" | "shortPath" | "titleOf"> & Pick<StatusPort, "updateThreadRowMeta">;
  layout: Pick<SidebarLayoutPort, "mobileSidebarEnabled" | "setSidebarOpen">;
  navigation: SidebarNavigation;
  workspace: SidebarWorkspace;
  commands: SidebarCommands;
  notices: Pick<
    NoticesPort,
    "getToastProject" | "toast" | "dismissToast" | "addPersistentError" | "removePersistentError"
  >;
  visibility: {
    initial?: SidebarVisibility | null;
    read(): Promise<SidebarVisibility>;
    write(project: string, hidden: boolean, expectedHiddenAt?: number): Promise<ProjectVisibility>;
    saved?(snapshot: SidebarVisibility): void;
  };
  onRender?(): void;
}
