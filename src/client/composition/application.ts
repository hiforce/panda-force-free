import type { ApplicationPorts } from "../application/ports.js";
import { composeConversationInteraction } from "./conversation-interaction.js";
import { composeWorkspaceLifecycle } from "./workspace-lifecycle.js";
import { composeWorkspaceChrome } from "./workspace-chrome.js";
import { createCreationSessionHost } from "./creation-session.js";
import { applyMemberEntry } from "./member-entry.js";
import { assembleHarnessSession } from "./harness.js";
import { assembleApplicationProjections } from "../application/application-projections.js";
import { assembleSessionFeatures } from "./session-features.js";
import { assembleSessionFoundation } from "./session-foundation.js";
import { assembleEnvironment } from "../application/environment.js";

// Connect UI actions only once all feature constructors have returned.
function action<T = void>() {
  let run: ((arg: T) => void) | undefined;
  return {
    bind(fn: (arg: T) => void) {
      if (run) throw Error("Duplicate action binding");
      run = fn;
    },
    invoke(arg: T) {
      if (!run) throw Error("Action invoked during assembly");
      run(arg);
    },
  };
}
// Composition root. Read/write grants are supplied per feature.
export function startApplication() {
  applyMemberEntry();
  const creationSession = createCreationSessionHost();
  const activeCreation = creationSession.current;
  const environment: ApplicationPorts["environment"] = Object.freeze(assembleEnvironment());
  const foundation = assembleSessionFoundation(environment);
  const folder = action(),
    settingsAction = action(),
    workbenchRoute = action<string>();
  const session = assembleSessionFeatures(environment, foundation, activeCreation, folder.invoke);
  const interaction: ReturnType<typeof composeConversationInteraction> = composeConversationInteraction({
    environment,
    foundation,
    session,
    activeCreation,
    openModelSettings: settingsAction.invoke,
    restoreSidebar: () => foundation.repositories.restoreSidebar(),
  });
  const lifecycle = composeWorkspaceLifecycle({
    environment,
    foundation,
    session,
    interaction,
    navigateWorkbench: workbenchRoute.invoke,
  });
  const chrome: ReturnType<typeof composeWorkspaceChrome> = composeWorkspaceChrome({
    environment,
    foundation,
    session,
    interaction,
    lifecycle,
    creationSession,
  });
  const { transport, notices, delivery, viewport, images, clipboard } = foundation;
  const { composer, models, details, review, goals, status, activity, approvals, uploads, settings, account, panels } =
    session;
  const { navigation, workspace, timeline, sideTasks, messages, queue, sidebarLayout } = interaction;
  const { connection, sidebar, startup } = lifecycle;
  const { workbench, sessionWorkspace, bindings, localization, diagnostics, workbenchChrome, composerInteractions } =
    chrome;
  folder.bind(() => workspace.openFolderPicker());
  settingsAction.bind(() => sessionWorkspace.openSettings("model"));
  workbenchRoute.bind((path) => workbench.workbench.navigate(path));
  assembleHarnessSession({
    environment,
    transport,
    composer,
    creation: activeCreation,
    navigation,
    models,
    notices,
    wakeConversation: () => interaction.synchronization.scheduleActiveThreadSync(0),
    emit: (message) => connection.handle(message),
  });
  assembleApplicationProjections({
    attach: environment.attachProjectionUpdates,
    renderBatch: environment.renderBatch,
    transport,
    connection,
    navigation: { workbench, sidebar, workspace },
    session: { workspace: sessionWorkspace, details, review, goals, status, models },
    stream: { activity, composer, timeline, sideTasks, delivery, approvals, messages },
  }).bind();
  bindings.bind();
  localization.bind();
  queue.bind();
  details.bind();
  startup.bind();
  viewport.bind();
  navigation.bind();
  uploads.bind();
  settings.bind();
  account.bind();
  images.bind();
  clipboard.bind();
  panels.bind();
  sessionWorkspace.bind();
  diagnostics.bind();
  sidebarLayout.bind();
  workbenchChrome.bind();
  workspace.bind();
  sidebar.bind();
  composerInteractions.bind();
  startup.boot().catch((error) => {
    environment.workspacePreparation.fail("configuration");
    console.error("[panda-force] workspace preparation failed", error);
  });
}
