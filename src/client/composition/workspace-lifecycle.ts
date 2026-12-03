import { createInputDeliveryEvents } from "../application/delivery.js";
import { assembleNotifications } from "../application/notifications.js";
import type { ApplicationPorts } from "../application/ports.js";
import { createProjectActions } from "./project-actions.js";
import { assembleConnection } from "../application/connection.js";
import { composeApplicationStartup } from "./application-startup.js";
import { assembleSidebar, createSessionDeletion } from "../application/workspace-services.js";

interface WorkspaceLifecycleOptions {
  environment: ApplicationPorts["environment"];
  foundation: Pick<ApplicationPorts, "transport" | "delivery" | "notices" | "repositories" | "timing" | "viewport">;
  session: Pick<
    ApplicationPorts,
    | "projects"
    | "status"
    | "account"
    | "approvals"
    | "composer"
    | "panels"
    | "usage"
    | "models"
    | "settings"
    | "history"
    | "goals"
    | "review"
  >;
  interaction: Pick<
    ApplicationPorts,
    "navigation" | "workspace" | "sidebarLayout" | "commands" | "synchronization" | "suggestions" | "queue" | "messages"
  >;
  navigateWorkbench(path: string): void;
}

export function composeWorkspaceLifecycle({
  environment,
  foundation,
  session,
  interaction,
  navigateWorkbench,
}: WorkspaceLifecycleOptions) {
  const { transport, delivery, notices, repositories, timing, viewport } = foundation;
  const { projects, status, account, approvals, composer, panels, usage, models, settings, history, goals, review } =
    session;
  const { navigation, workspace, sidebarLayout, commands, synchronization, suggestions, queue, messages } = interaction;
  const notifications: ApplicationPorts["notifications"] = Object.freeze(
    assembleNotifications({
      viewUpdates: environment.viewUpdates,
      mutations: environment.stateFor("notifications").mutations,
      sessions: environment.sessions,
      state: environment.stateFor("notifications").state,
      $: environment.$,
      messagesPort: messages,
      modelsPort: models,
      statusPort: status,
      noticesPort: notices,
      inputEvents: createInputDeliveryEvents(queue, delivery),
      timingPort: timing,
      goalsPort: goals,
      approvalsPort: approvals,
      synchronizationPort: synchronization,
      usagePort: usage,
      accountPort: account,
      composerPort: composer,
      viewportPort: viewport,
      reviewPort: review,
    }),
  );
  const projectActions = createProjectActions(projects.businessProjects, environment.t, navigateWorkbench, () =>
    environment.viewUpdates.request("workbench"),
  );
  const sidebar: ApplicationPorts["sidebar"] = Object.freeze(
    assembleSidebar({
      deleteSession: createSessionDeletion(transport, delivery),
      viewUpdates: environment.viewUpdates,
      mutations: environment.stateFor("sidebar").mutations,
      sessions: environment.sessions,
      $: environment.$,
      t: environment.t,
      escapeHtml: environment.escapeHtml,
      shortPath: environment.shortPath,
      titleOf: environment.titleOf,
      workspacePreparation: environment.workspacePreparation,
      projectsPort: projects,
      repositoriesPort: repositories,
      navigationPort: navigation,
      associateProject: projectActions.associateSession,
      workspacePort: workspace,
      sidebarLayoutPort: sidebarLayout,
      statusPort: status,
      commandsPort: commands,
      noticesPort: notices,
      synchronizationPort: synchronization,
      state: environment.stateFor("sidebar").state,
    }),
  );
  const startup: ApplicationPorts["startup"] = Object.freeze(
    composeApplicationStartup(environment, {
      transport,
      account,
      approvals,
      composer,
      sidebar,
      panels,
      usage,
      models,
      navigation,
      synchronization,
      notices,
      repositories,
      suggestions,
      projects,
      sidebarLayout,
      workspace,
      settings,
      status,
    }),
  );
  const connection: ApplicationPorts["connection"] = Object.freeze(
    assembleConnection({
      transportPort: transport,
      viewUpdates: environment.viewUpdates,
      mutations: environment.stateFor("connection").mutations,
      state: environment.stateFor("connection").state,
      workspacePreparation: environment.workspacePreparation,
      startupPort: startup,
      synchronizationPort: synchronization,
      sidebarPort: sidebar,
      notificationsPort: notifications,
      historyPort: history,
      approvalsPort: approvals,
      projectsPort: projects,
      usagePort: usage,
    }),
  );
  return { projectActions, sidebar, startup, connection, notifications };
}
