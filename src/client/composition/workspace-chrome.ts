import type { ApplicationPorts } from "../application/ports.js";
import type { createCreationSessionHost } from "./creation-session.js";
import type { composeWorkspaceLifecycle } from "./workspace-lifecycle.js";
import { workbenchShellActions } from "./workbench-actions.js";
import { workbenchSessionScope, workspaceRecent } from "./workbench-state.js";
import { createCreationBridge } from "./creation-bridge.js";
import { createWorkbenchContent } from "./workbench-content.js";
import { assembleBindings } from "../application/bindings.js";
import { assembleComposerInteractions } from "../application/composer-interactions.js";
import { assembleDiagnostics } from "../application/diagnostics.js";
import { assembleLocalization } from "../application/localization.js";
import { assembleWorkbench } from "./workbench.js";
import { assembleWorkbenchChrome } from "../application/workbench-chrome.js";
import { assembleSessionWorkspace } from "../application/session-workspace.js";

interface WorkspaceChromeOptions {
  environment: ApplicationPorts["environment"];
  foundation: Pick<
    ApplicationPorts,
    "viewport" | "notices" | "images" | "identity" | "repositories" | "timing" | "transport"
  >;
  session: Pick<
    ApplicationPorts,
    | "uploads"
    | "composer"
    | "models"
    | "goals"
    | "projects"
    | "settings"
    | "panels"
    | "status"
    | "approvals"
    | "account"
    | "usage"
    | "review"
    | "details"
  >;
  interaction: Pick<
    ApplicationPorts,
    | "suggestions"
    | "queue"
    | "submission"
    | "workspace"
    | "timeline"
    | "messages"
    | "navigation"
    | "sidebarLayout"
    | "synchronization"
  >;
  lifecycle: Pick<
    ReturnType<typeof composeWorkspaceLifecycle>,
    "projectActions" | "sidebar" | "startup" | "notifications"
  >;
  creationSession: ReturnType<typeof createCreationSessionHost>;
}

export function composeWorkspaceChrome({
  environment,
  foundation,
  session,
  interaction,
  lifecycle,
  creationSession,
}: WorkspaceChromeOptions) {
  const { viewport, notices, images, identity, repositories, timing } = foundation;
  const {
    uploads,
    composer,
    models,
    goals,
    projects,
    settings,
    panels,
    status,
    approvals,
    account,
    usage,
    review,
    details,
  } = session;
  const { suggestions, queue, submission, workspace, timeline, messages, navigation, sidebarLayout, synchronization } =
    interaction;
  const { projectActions, sidebar, startup, notifications } = lifecycle;
  const activeCreation = creationSession.current;
  const composerInteractions: ApplicationPorts["composerInteractions"] = Object.freeze(
    assembleComposerInteractions({
      t: environment.t,
      mutations: environment.stateFor("composerInteractions").mutations,
      state: environment.stateFor("composerInteractions").state,
      $: environment.$,
      composerPort: composer,
      suggestionsPort: suggestions,
      uploadsPort: uploads,
      queuePort: queue,
      submissionPort: submission,
      workspacePort: workspace,
    }),
  );
  const workbenchState = environment.stateFor("workbench").state;
  const workbenchScope = workbenchSessionScope(workbenchState);
  const creationBridge = createCreationBridge({
    cwd: workbenchScope.cwd,
    composer,
    controls: () => models.sessionControlView(),
    openGoal: (id, draft) => goals.openGoalDialog(id, draft),
    clear: () => timeline.clearConversationRuntime(),
    render: (item, turn) => messages.upsertItem(item, turn),
    viewport,
    requestProjection: (target) => environment.viewUpdates.request(target),
  });
  const workbench = Object.freeze(
    assembleWorkbench({
      identity: environment.identityKey,
      t: environment.t,
      i18n: environment.i18n,
      workspacePreparation: environment.workspacePreparation,
      state: workbenchState,
      catalog: projects.businessProjects,
      routes: {
        openThread: (id) => navigation.openThread(id),
        startNewTask: (options) => navigation.startNewTask(options),
        openSettings: (page, options) => settings.openSettings(page, options),
        hideSettings: () => settings.hideSettings(),
      },
      actions: workbenchShellActions(sidebarLayout, panels, workspace),
      sessions: {
        openSessionMenu: (id, trigger) => sidebar.openSessionMenu(id, trigger),
        refreshSessionMenu: () => sidebar.refreshSessionMenu(),
        toggleProjectPinned: (path) => sidebar.toggleProjectPinned(path),
        isProjectPinned: (path) => sidebar.isProjectPinned(path),
        deriveSessionStatus: (thread) => status.deriveSessionStatus(thread),
        hasPendingApproval: (id) => approvals.hasPendingApproval(id),
      },
      projects: projectActions,
      features: createWorkbenchContent({
        t: environment.t,
        i18n: environment.i18n,
        identityKey: environment.identityKey as string,
        creationProject: workbenchScope.creationProject,
        isInSession: workbenchScope.isInSession,
        catalog: projects.businessProjects,
        recent: workspaceRecent(foundation.transport, synchronization),
        startTask: (options) => navigation.startNewTask(options),
        creationBridge,
        mountCreation: creationSession.mount,
      }),
      onViewChange: () => environment.viewUpdates.request("sessionWorkspace"),
    }),
  );
  const localization = Object.freeze(
    assembleLocalization({
      composerPort: composer,
      viewUpdates: environment.viewUpdates,
      $: environment.$,
      i18n: environment.i18n,
      state: environment.stateFor("localization").state,
      t: environment.t,
      workspacePort: workspace,
      accountPort: account,
      modelsPort: models,
      usagePort: usage,
      noticesPort: notices,
      settingsPort: settings,
    }),
  );
  const bindings: ApplicationPorts["bindings"] = Object.freeze(
    assembleBindings({
      i18n: environment.i18n,
      $: environment.$,
      workspacePreparation: environment.workspacePreparation,
      state: environment.stateFor("bindings").state,
      imagesPort: images,
      panelsPort: panels,
      localizationPort: localization,
      synchronizationPort: synchronization,
      sidebarLayoutPort: sidebarLayout,
      usagePort: usage,
      identityPort: identity,
      modelsPort: models,
      settingsPort: settings,
      workbenchPort: workbench,
      navigationPort: navigation,
    }),
  );
  const diagnostics: ApplicationPorts["diagnostics"] = Object.freeze(
    assembleDiagnostics({
      viewUpdates: environment.viewUpdates,
      stateDomains: environment.stateDomains,
      state: environment.stateFor("diagnostics").state,
      statusPort: status,
      workbenchPort: workbench,
      repositoriesPort: repositories,
      notificationsPort: notifications,
      approvalsPort: approvals,
      panelsPort: panels,
      synchronizationPort: synchronization,
      reviewPort: review,
      accountPort: account,
      workspacePort: workspace,
      imagesPort: images,
      navigationPort: navigation,
      startupPort: startup,
      sidebarLayoutPort: sidebarLayout,
      settingsPort: settings,
      modelsPort: models,
      viewportPort: viewport,
    }),
  );
  const sessionWorkspace: ApplicationPorts["sessionWorkspace"] = Object.freeze(
    assembleSessionWorkspace({
      state: environment.stateFor("sessionWorkspace").state,
      identity: environment.identityKey,
      t: environment.t,
      i18n: environment.i18n,
      modelsPort: models,
      statusPort: status,
      approvalsPort: approvals,
      projectsPort: projects,
      sessionAccess: {
        activeCreation,
        associateProject: projectActions.associateSession,
        openSearch: () => workbench.workbench.openSearch(),
      },
      panelsPort: panels,
      detailsPort: details,
      timingPort: timing,
      noticesPort: notices,
      sidebarLayoutPort: sidebarLayout,
    }),
  );
  const workbenchChrome = assembleWorkbenchChrome({
    t: environment.t,
    i18n: environment.i18n,
    workbenchPort: workbench,
    settingsPort: settings,
    sidebarLayoutPort: sidebarLayout,
    sessionWorkspacePort: sessionWorkspace,
    noticesPort: notices,
  });
  return { composerInteractions, workbench, localization, bindings, diagnostics, sessionWorkspace, workbenchChrome };
}
