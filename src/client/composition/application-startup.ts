import { bindModelLogout, bindStartupRetries, createWorkspaceBoot } from "../application/startup-actions.js";
import { assembleStartup } from "../application/startup.js";
import { createWorkspaceStartup } from "../application/startup-configuration.js";
import { createStartupSessionPresentation, createStartupSessionReads } from "../application/startup-session-reads.js";
import type { ApplicationPorts } from "../application/ports.js";

type StartupPeers = Pick<
  ApplicationPorts,
  | "transport"
  | "account"
  | "approvals"
  | "composer"
  | "sidebar"
  | "panels"
  | "usage"
  | "models"
  | "navigation"
  | "synchronization"
  | "notices"
  | "repositories"
  | "suggestions"
  | "projects"
  | "sidebarLayout"
  | "workspace"
  | "settings"
  | "status"
>;

export function composeApplicationStartup(environment: ApplicationPorts["environment"], peers: StartupPeers) {
  const { $, t, sessions, configurationReadiness, workspacePreparation, viewUpdates } = environment;
  const { state, mutations } = environment.stateFor("startup");
  const avatar = $("#settingsAccountAvatar");
  const observer = new IntersectionObserver((entries) => {
    if (entries.some((e) => e.isIntersecting)) {
      observer.disconnect();
      void peers.account.loadAccount();
    }
  });
  observer.observe(avatar);
  observer.observe($("#settingsAutoReviewToggle"));
  const dialog = document.getElementById("sessionSettingsDialog");
  if (dialog) observer.observe(dialog);
  const shared = {
    $,
    state,
    sessions,
    workspacePreparation,
    viewUpdates,
    repositoriesPort: peers.repositories,
    composerPort: peers.composer,
  };
  const workspace = createWorkspaceStartup({
    ...shared,
    mutations,
    navigationPort: peers.navigation,
    synchronizationPort: peers.synchronization,
    workspacePort: peers.workspace,
    settingsPort: peers.settings,
  });
  const sessionReads = createStartupSessionReads({
    state,
    configurationReadiness,
    transportPort: peers.transport,
    navigationPort: peers.navigation,
    synchronizationPort: peers.synchronization,
    modelsPort: peers.models,
    presentation: createStartupSessionPresentation({
      ...shared,
      t,
      noticesPort: peers.notices,
      suggestionsPort: peers.suggestions,
    }),
    preload(refreshAccount) {
      if (refreshAccount) void peers.account.loadAccount(true);
      void peers.approvals.refreshPendingApprovals();
      void peers.sidebar.loadProjectVisibility().catch(() => {});
      if (peers.usage.usagePageVisible()) peers.usage.loadUsage();
    },
  });
  async function clearSessionCaches() {
    peers.repositories.sidebarCache.clear({ disableWrites: true });
    peers.status.sessionRuntime.clear();
    await peers.repositories.conversations.clear();
  }

  return assembleStartup({
    sessionReads,
    stopSynchronization: () => peers.synchronization.stopSynchronization(),
    clearSessionCaches,
    saveComposerDraft: () => viewUpdates.request("composerDraft"),
    disposeViews() {
      observer.disconnect();
      peers.sidebar.dispose();
      peers.panels.dispose();
      peers.approvals.approvalMenuController.dispose();
      peers.notices.dismissToast();
      peers.repositories.persistentConversationCache.close();
    },
    boot: createWorkspaceBoot({
      workspacePreparation,
      configurationReadiness,
      viewUpdates,
      sidebarLayoutPort: peers.sidebarLayout,
      modelsPort: peers.models,
      repositoriesPort: peers.repositories,
      projectsPort: peers.projects,
      sidebarPort: peers.sidebar,
      navigationPort: peers.navigation,
      transportPort: peers.transport,
      prepareWorkspace: workspace.prepareWorkspace,
    }),
    bindRetries: () =>
      bindStartupRetries({
        state,
        workspacePreparation,
        transportPort: peers.transport,
        synchronizationPort: peers.synchronization,
        sidebarPort: peers.sidebar,
        projectsPort: peers.projects,
        modelsPort: peers.models,
        retryConfiguration: workspace.retryConfiguration,
      }),
    bindModelLogout: () =>
      bindModelLogout({
        $,
        transportPort: peers.transport,
        accountPort: peers.account,
        noticesPort: peers.notices,
        clearSessionCaches,
      }),
  });
}
