import type { DataView } from "../../shared/data-view.js";
import type { ProductProject } from "../../shared/data-contracts.js";
import type { MessageId } from "../../shared/i18n/messages.js";
import type { SessionSummary } from "../../shared/engine/types.js";
import type {
  ApprovalsPort,
  BusinessProjects,
  EnvironmentPort,
  NavigationPort,
  SettingsPort,
  SidebarPort,
  StatusPort,
} from "./features.js";
import type { StateReader } from "./ownership.js";
import type { WorkbenchRoute, WorkbenchView } from "../../shared/workbench-routes.js";

export interface ProjectActions {
  edit(project?: DataView<ProductProject> | null): Promise<void>;
  associate(project: string | null, sessions?: string[]): Promise<void>;
  associateSession(id: string): Promise<void>;
}

export type WorkbenchRoutes = Pick<NavigationPort, "openThread" | "startNewTask"> &
  Pick<SettingsPort, "openSettings" | "hideSettings">;

export type WorkbenchSessionList = Pick<
  SidebarPort,
  "openSessionMenu" | "refreshSessionMenu" | "isProjectPinned" | "toggleProjectPinned"
> &
  Pick<StatusPort, "deriveSessionStatus"> &
  Pick<ApprovalsPort, "hasPendingApproval">;

export interface WorkbenchShellActions {
  chooseFolder(): void;
  openFiles(): void;
  closeSidebar(): void;
}

type Mount<Args extends unknown[]> = {
  show(host: HTMLElement, ...args: Args): void;
  hide(): void;
};

type Navigate = (path: string) => void;

export type ComposerMount = (
  host: HTMLElement,
  project: string,
  closed: () => void,
  options?: { activity?: boolean },
) => { update(): void; dispose(): void };

interface NavigationSurfaces {
  memorySource: Mount<[url: URL, id: string]>;
  projectCode: Mount<[id: string]>;
  projectMemory: Mount<[id: string]>;
  projectContent: Mount<[id: string]>;
  skills: Mount<[section: string, engine: string]>;
  publish: Mount<[id: string, project: string]>;
  bots: Mount<[options: { route: string; identity?: string }]>;
  botNavigation: { mount(host: HTMLElement | null, path: string): void };
}

interface ConversationSurfaces {
  creationWorkspace: { show(): void; hide(): void; update(): void; startFresh(): void };
  composerMount: ComposerMount;
  creative: Mount<[]>;
  gadgetHome: Mount<[]> & { refresh(): unknown };
}

type DocumentSurface = Mount<[project: string, document: string, knowledge: string, embedded?: boolean]>;
type ToolSurface = Mount<[id: string, url: URL]> & {
  nav: HTMLElement;
  label(id: string): MessageId | undefined;
  render(id: string): void;
};

export interface WorkbenchRegistration {
  content: HTMLElement;
  documents: DocumentSurface;
  tools: ToolSurface;
  navigation: NavigationSurfaces;
  conversation: ConversationSurfaces;
}

export interface WorkbenchSurfaces {
  notifications(navigate: Navigate): { render(): void };
  documents(onFocus: (active: boolean) => void): DocumentSurface;
  navigation(args: {
    navigate: Navigate;
    mountComposer: ComposerMount;
    updateCreation: () => void;
  }): NavigationSurfaces;
  tools(navigate: Navigate): ToolSurface;
  conversation(args: {
    navigate: Navigate;
    openSession(id: string): void;
    visibleThreads(): DataView<SessionSummary>[];
    allProjects(): ProductProject[];
    status(session: DataView<SessionSummary>): MessageId;
  }): ConversationSurfaces;
  register(args: WorkbenchRegistration): {
    hideInactive(active: WorkbenchView): void;
    show(active: WorkbenchView, route: WorkbenchRoute, routeUrl: URL, url: URL): boolean;
    scheduleCreation(key: string): void;
  };
  mountContentSearch(host: HTMLElement, projects: Pick<ProductProject, "id" | "name">[]): { close(): void };
  saveDraft(scope: string): void;
  restoreDraft(): void;
}

export interface WorkbenchOptions {
  state: StateReader<"workbench">;
  t: EnvironmentPort["t"];
  i18n: EnvironmentPort["i18n"];
  preparation: EnvironmentPort["workspacePreparation"];
  identityKey?: string;
  catalog: BusinessProjects;
  routes: WorkbenchRoutes;
  actions: WorkbenchShellActions;
  sessions: WorkbenchSessionList;
  projects: ProjectActions;
  features: WorkbenchSurfaces;
  signals: {
    restricted(): boolean;
    onViewChange(): void;
    creationRoute(url?: URL): { id: string; key: string } | null;
  };
}
