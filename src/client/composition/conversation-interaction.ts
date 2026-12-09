import type { ApplicationPorts } from "../application/ports.js";
import type { createCreationSessionHost } from "./creation-session.js";
import { assembleCommands } from "../application/commands.js";
import { assembleInputSessions } from "../application/input-sessions.js";
import { assembleMessages } from "../application/messages.js";
import { assembleNavigation } from "../application/navigation.js";
import { assembleQueue } from "../application/queue.js";
import { assembleSideTasks } from "../application/side-tasks.js";
import { assembleSidebarLayout } from "../application/sidebar-layout.js";
import { assembleSubmission } from "../application/submission.js";
import { assembleSuggestions } from "../application/suggestions.js";
import { composeSessionSynchronization } from "./session-synchronization.js";
import { assembleTimeline } from "../application/timeline.js";
import { assembleWorkspace } from "../application/workspace.js";

interface ConversationInteractionOptions {
  environment: ApplicationPorts["environment"];
  foundation: Pick<
    ApplicationPorts,
    | "transport"
    | "delivery"
    | "notices"
    | "timing"
    | "viewport"
    | "repositories"
    | "turnFrames"
    | "identity"
    | "clipboard"
  >;
  session: Pick<
    ApplicationPorts,
    "settings" | "uploads" | "composer" | "models" | "activity" | "review" | "status" | "history" | "projects" | "goals"
  >;
  activeCreation: ReturnType<typeof createCreationSessionHost>["current"];
  openModelSettings(): void;
  restoreSidebar(): void;
}

export function composeConversationInteraction({
  environment,
  foundation,
  session,
  activeCreation,
  openModelSettings,
  restoreSidebar,
}: ConversationInteractionOptions) {
  const { transport, delivery, notices, timing, viewport, repositories, turnFrames, identity, clipboard } = foundation;
  const { settings, uploads, composer, models, activity, review, status, history, projects, goals } = session;
  const sidebarLayout: ApplicationPorts["sidebarLayout"] = Object.freeze(
    assembleSidebarLayout({
      viewUpdates: environment.viewUpdates,
      $: environment.$,
      noticesPort: notices,
      t: environment.t,
      settingsPort: settings,
    }),
  );
  const queue: ApplicationPorts["queue"] = Object.freeze(
    assembleQueue({
      transportPort: transport,
      selection: environment.selection,
      viewUpdates: environment.viewUpdates,
      mutations: environment.stateFor("queue").mutations,
      $: environment.$,
      t: environment.t,
      state: environment.stateFor("queue").state,
      deliveryPort: delivery,
      noticesPort: notices,
      uploadsPort: uploads,
      composerPort: composer,
      modelsPort: models,
      suggestionsPort: {
        closeComposerAutocomplete: () => suggestions.closeComposerAutocomplete(),
        renderContextTray: () => suggestions.renderContextTray(),
      },
      prepareInputSession: (input) => inputSessions.prepareInputSession(input),
    }),
  );
  const sideTasks: ApplicationPorts["sideTasks"] = Object.freeze(
    assembleSideTasks({
      renderBatch: environment.renderBatch,
      mutations: environment.stateFor("sideTasks").mutations,
      state: environment.stateFor("sideTasks").state,
      $: environment.$,
      escapeHtml: environment.escapeHtml,
      openThread: (id, summary) => navigation.openThread(id, summary),
    }),
  );
  const messages: ApplicationPorts["messages"] = Object.freeze(
    assembleMessages({
      turnFramesPort: turnFrames,
      viewUpdates: environment.viewUpdates,
      mutations: environment.stateFor("messages").mutations,
      $: environment.$,
      state: environment.stateFor("messages").state,
      t: environment.t,
      identityPort: identity,
      sideTasksPort: sideTasks,
      viewportPort: viewport,
      activityPort: activity,
      sendQuestionAnswer: (text, threadId) => submission.submitPrompt({ preventDefault() {} }, { text, threadId }),
      queuePort: queue,
      timingPort: timing,
      clipboardPort: clipboard,
      reviewPort: review,
    }),
  );
  const timeline: ApplicationPorts["timeline"] = Object.freeze(
    assembleTimeline({
      renderBatch: environment.renderBatch,
      selection: environment.selection,
      viewUpdates: environment.viewUpdates,
      mutations: environment.stateFor("timeline").mutations,
      state: environment.stateFor("timeline").state,
      $: environment.$,
      t: environment.t,
      statusPort: status,
      viewportPort: viewport,
      historyPort: history,
      noticesPort: notices,
      queuePort: queue,
      timingPort: timing,
      messagesPort: messages,
    }),
  );
  const workspace: ApplicationPorts["workspace"] = Object.freeze(
    assembleWorkspace({
      viewUpdates: environment.viewUpdates,
      mutations: environment.stateFor("workspace").mutations,
      $: environment.$,
      escapeHtml: environment.escapeHtml,
      state: environment.stateFor("workspace").state,
      t: environment.t,
      shortPath: environment.shortPath,
      titleOf: environment.titleOf,
      timelinePort: timeline,
      modelsPort: models,
      composerPort: composer,
      startNewTask: (options) => navigation.startNewTask(options),
      projectsPort: projects,
      goalsPort: goals,
      queuePort: queue,
      activeCreation,
    }),
  );
  const suggestions: ApplicationPorts["suggestions"] = Object.freeze(
    assembleSuggestions({
      viewUpdates: environment.viewUpdates,
      mutations: environment.stateFor("suggestions").mutations,
      $: environment.$,
      escapeHtml: environment.escapeHtml,
      state: environment.stateFor("suggestions").state,
      titleOf: environment.titleOf,
      shortPath: environment.shortPath,
      t: environment.t,
      workspacePort: workspace,
      modelsPort: models,
      composerPort: composer,
      noticesPort: notices,
      submitNativeSlashCommand: (thread, command) => commands.submitNativeSlashCommand(thread, command),
    }),
  );
  const synchronization: ApplicationPorts["synchronization"] = Object.freeze(
    composeSessionSynchronization(environment, {
      goals,
      transport,
      status,
      repositories,
      models,
      queue,
      history,
      timing,
      timeline,
      composer,
      viewport,
    }),
  );
  const navigation: ApplicationPorts["navigation"] = Object.freeze(
    assembleNavigation({
      selection: environment.selection,
      viewUpdates: environment.viewUpdates,
      mutations: environment.stateFor("navigation").mutations,
      sessions: environment.sessions,
      state: environment.stateFor("navigation").state,
      $: environment.$,
      t: environment.t,
      projectsPort: projects,
      workspacePort: workspace,
      composerPort: composer,
      goalsPort: goals,
      synchronizationPort: synchronization,
      timelinePort: timeline,
      reviewPort: review,
      suggestionsPort: suggestions,
      modelsPort: models,
      statusPort: status,
      viewportPort: viewport,
      historyPort: history,
      repositoriesPort: repositories,
      queuePort: queue,
      noticesPort: notices,
      configurationReadiness: environment.configurationReadiness,
    }),
  );
  restoreSidebar();
  const inputSessions: ApplicationPorts["inputSessions"] = Object.freeze(
    assembleInputSessions({
      transportPort: transport,
      selection: environment.selection,
      viewUpdates: environment.viewUpdates,
      sessions: environment.sessions,
      state: environment.stateFor("inputSessions").state,
      navigationPort: navigation,
      workspacePort: workspace,
      projectsPort: projects,
      deliveryPort: delivery,
    }),
  );
  const commands: ApplicationPorts["commands"] = Object.freeze(
    assembleCommands({
      openModelSettings,
      transportPort: transport,
      viewUpdates: environment.viewUpdates,
      sessions: environment.sessions,
      state: environment.stateFor("commands").state,
      $: environment.$,
      t: environment.t,
      composerPort: composer,
      modelsPort: models,
      workspacePort: workspace,
      noticesPort: notices,
      navigationPort: navigation,
      goalsPort: goals,
    }),
  );
  const submission: ApplicationPorts["submission"] = Object.freeze(
    assembleSubmission({
      activeCreation,
      transportPort: transport,
      selection: environment.selection,
      viewUpdates: environment.viewUpdates,
      mutations: environment.stateFor("submission").mutations,
      state: environment.stateFor("submission").state,
      t: environment.t,
      $: environment.$,
      deliveryPort: delivery,
      suggestionsPort: suggestions,
      modelsPort: models,
      composerPort: composer,
      commandsPort: commands,
      uploadsPort: uploads,
      noticesPort: notices,
      synchronizationPort: synchronization,
      inputSessionsPort: inputSessions,
    }),
  );
  return {
    sidebarLayout,
    queue,
    sideTasks,
    messages,
    timeline,
    workspace,
    suggestions,
    synchronization,
    navigation,
    commands,
    submission,
  };
}
