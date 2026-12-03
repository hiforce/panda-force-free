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

// Composition root. Read/write grants are supplied per feature.
export function startApplication() {
  applyMemberEntry();
  const creationSession = createCreationSessionHost();
  const activeCreation = creationSession.current;
  const environment: ApplicationPorts["environment"] = Object.freeze(assembleEnvironment());
  const foundation = assembleSessionFoundation(environment);
  const session = assembleSessionFeatures(environment, foundation, activeCreation, () =>
    interaction.workspace.openFolderPicker(),
  );
  const interaction: ReturnType<typeof composeConversationInteraction> = composeConversationInteraction({
    environment,
    foundation,
    session,
    activeCreation,
    openModelSettings: () => chrome.sessionWorkspace.openSettings("model"),
    restoreSidebar: () => foundation.repositories.restoreSidebar(),
  });
  const lifecycle = composeWorkspaceLifecycle({
    environment,
    foundation,
    session,
    interaction,
    navigateWorkbench: (path) => chrome.workbench.workbench.navigate(path),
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
  assembleHarnessSession({
    environment,
    transport,
    composer,
    creation: activeCreation,
    navigation,
    models,
    notices,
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
