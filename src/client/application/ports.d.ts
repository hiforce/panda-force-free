import type { StateReader, StateWriter } from "../contracts/ownership.js";
import type { StateOwner } from "../contracts/state-grants.js";
import type * as Features from "../contracts/features.js";
export interface ApplicationPorts {
  applicationProjections: Features.ApplicationProjectionsPort;
  sessionWorkspace: Features.SessionWorkspacePort;
  localization: Features.LocalizationPort;
  history: Features.HistoryPort;
  queue: Features.QueuePort;
  status: Features.StatusPort;
  goals: Features.GoalsPort;
  approvals: Features.ApprovalsPort;
  models: Features.ModelsPort;
  composer: Features.ComposerPort;
  details: Features.DetailsPort;
  timing: Features.TimingPort;
  startup: Features.StartupPort;
  viewport: Features.ViewportPort;
  notices: Features.NoticesPort;
  navigation: Features.NavigationPort;
  commands: Features.CommandsPort;
  sideTasks: Features.SideTasksPort;
  turnFrames: Features.TurnFramesPort;
  connection: Features.ConnectionPort;
  timeline: Features.TimelinePort;
  transport: Features.TransportPort;
  review: Features.ReviewPort;
  activity: Features.ActivityPort;
  uploads: Features.UploadsPort;
  usage: Features.UsagePort;
  settings: Features.SettingsPort;
  account: Features.AccountPort;
  images: Features.ImagesPort;
  clipboard: Features.ClipboardPort;
  panels: Features.PanelsPort;
  bindings: Features.BindingsPort;
  diagnostics: Features.DiagnosticsPort;
  notifications: Features.NotificationsPort;
  suggestions: Features.SuggestionsPort;
  submission: Features.SubmissionPort;
  messages: Features.MessagesPort;
  environment: Features.EnvironmentPort;
  delivery: Features.DeliveryPort;
  sidebarLayout: Features.SidebarLayoutPort;
  synchronization: Features.SynchronizationPort;
  workspace: Features.WorkspacePort;
  repositories: Features.RepositoriesPort;
  inputSessions: Features.InputSessionsPort;
  identity: Features.IdentityPort;
  projects: Features.ProjectsPort;
  sidebar: Features.SidebarPort;
  workbench: Features.WorkbenchPort;
  composerInteractions: Features.ComposerInteractionsPort;
}
interface CommonOptions<O extends StateOwner = StateOwner> {
  drafts: ApplicationPorts["environment"]["drafts"];
  $: ApplicationPorts["environment"]["$"];
  configurationReadiness: ApplicationPorts["environment"]["configurationReadiness"];
  escapeHtml: ApplicationPorts["environment"]["escapeHtml"];
  i18n: ApplicationPorts["environment"]["i18n"];
  renderBatch: ApplicationPorts["environment"]["renderBatch"];
  selection: ApplicationPorts["environment"]["selection"];
  sessions: ApplicationPorts["environment"]["sessions"];
  shortPath: ApplicationPorts["environment"]["shortPath"];
  stateDomains: ApplicationPorts["environment"]["stateDomains"];
  t: ApplicationPorts["environment"]["t"];
  titleOf: ApplicationPorts["environment"]["titleOf"];
  viewUpdates: ApplicationPorts["environment"]["viewUpdates"];
  workspacePreparation: ApplicationPorts["environment"]["workspacePreparation"];
  identity: string | undefined;
  state: StateReader<O>;
  mutations: StateWriter<O>;
}
export type FeatureOptions<
  Fields extends keyof CommonOptions,
  Peers extends keyof ApplicationPorts = never,
  O extends StateOwner = StateOwner,
> = Pick<CommonOptions<O>, Fields> & { [K in Peers as `${K}Port`]: ApplicationPorts[K] };
export type SidebarOptions = FeatureOptions<
  | "viewUpdates"
  | "mutations"
  | "state"
  | "sessions"
  | "$"
  | "t"
  | "escapeHtml"
  | "shortPath"
  | "titleOf"
  | "workspacePreparation",
  never,
  "sidebar"
> & {
  projectsPort: Pick<ApplicationPorts["projects"], "businessProjects">;
  repositoriesPort: Pick<
    ApplicationPorts["repositories"],
    "cachedSidebar" | "conversations" | "evictConversationMemory" | "sidebarCache"
  >;
  navigationPort: Pick<ApplicationPorts["navigation"], "openThread" | "startNewTask">;
  workspacePort: Pick<
    ApplicationPorts["workspace"],
    "selectWorkbenchProject" | "setProjectless" | "setWorkspace" | "useProjectless"
  >;
  sidebarLayoutPort: Pick<ApplicationPorts["sidebarLayout"], "mobileSidebarEnabled" | "setSidebarOpen">;
  statusPort: Pick<ApplicationPorts["status"], "sessionRuntime" | "updateThreadRowMeta">;
  commandsPort: Pick<ApplicationPorts["commands"], "submitNativeSlashCommand">;
  noticesPort: Pick<
    ApplicationPorts["notices"],
    "addPersistentError" | "dismissToast" | "getToastProject" | "removePersistentError" | "toast"
  >;
  synchronizationPort: Pick<ApplicationPorts["synchronization"], "refreshThreadList">;
  associateProject: import("../contracts/workbench.js").ProjectActions["associateSession"];
  deleteSession: (id: string) => Promise<unknown>;
};
export type BindingsOptions = FeatureOptions<"i18n" | "$" | "workspacePreparation" | "state", never, "bindings"> & {
  imagesPort: Pick<ApplicationPorts["images"], "closeImageViewer" | "openImageViewer">;
  panelsPort: Pick<
    ApplicationPorts["panels"],
    | "closeFilesDialog"
    | "filePreview"
    | "fitTerminal"
    | "setSidePanelOpen"
    | "setSummaryPanelOpen"
    | "syncOverlayPanelMode"
  >;
  localizationPort: Pick<ApplicationPorts["localization"], "refreshLocalizedRuntime">;
  synchronizationPort: Pick<ApplicationPorts["synchronization"], "resumeSessionSync">;
  sidebarLayoutPort: Pick<
    ApplicationPorts["sidebarLayout"],
    "mobileSidebarEnabled" | "setSidebarOpen" | "setSidebarSearchOpen" | "syncSidebarLayout"
  >;
  usagePort: Pick<ApplicationPorts["usage"], "loadUsage" | "pauseUsageRefresh" | "usagePageVisible">;
  identityPort: Pick<ApplicationPorts["identity"], "imageCwd">;
  modelsPort: Pick<ApplicationPorts["models"], "closeModelMenu" | "closePermissionMenu" | "loadModels">;
  settingsPort: Pick<ApplicationPorts["settings"], "closeSettings">;
  workbenchPort: Pick<ApplicationPorts["workbench"], "workbench">;
  navigationPort: Pick<ApplicationPorts["navigation"], "startNewTask">;
};
