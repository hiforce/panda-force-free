import { assembleComposer } from "../application/composer.js";
import { assembleDetails } from "../application/details.js";
import { assembleApprovals, assembleGoals, assembleModels, assembleStatus } from "./session-engine.js";
import { assembleHistory } from "../application/history.js";
import {
  assembleAccount,
  assembleActivity,
  assembleReview,
  assembleUploads,
  assembleUsage,
} from "../application/interface-services.js";
import { assembleSettings } from "../application/settings.js";
import { assemblePanels } from "../application/panels.js";
import { assembleProjects } from "../application/workspace-services.js";
import type { ActiveCreationSession } from "../contracts/session-workspace.js";
import type { ApplicationPorts } from "../application/ports.js";
import type { assembleSessionFoundation } from "./session-foundation.js";

/** Assembles project, composer and engine views from the ready session foundation. */
export function assembleSessionFeatures(
  environment: ApplicationPorts["environment"],
  foundation: ReturnType<typeof assembleSessionFoundation>,
  activeCreation: ActiveCreationSession,
  openFolderPicker: ApplicationPorts["workspace"]["openFolderPicker"],
) {
  const { turnFrames, transport, delivery, repositories, timing, viewport, notices, images, clipboard } = foundation;
  const projects: ApplicationPorts["projects"] = Object.freeze(
    assembleProjects({
      viewUpdates: environment.viewUpdates,
      state: environment.stateFor("projects").state,
    }),
  );
  const history: ApplicationPorts["history"] = Object.freeze(
    assembleHistory({
      transportPort: transport,
      selection: environment.selection,
      viewUpdates: environment.viewUpdates,
      mutations: environment.stateFor("history").mutations,
      sessions: environment.sessions,
      $: environment.$,
      t: environment.t,
      state: environment.stateFor("history").state,
      repositoriesPort: repositories,
      noticesPort: notices,
    }),
  );
  const status: ApplicationPorts["status"] = Object.freeze(
    assembleStatus({
      viewUpdates: environment.viewUpdates,
      $: environment.$,
      t: environment.t,
      i18n: environment.i18n,
      titleOf: environment.titleOf,
      shortPath: environment.shortPath,
      escapeHtml: environment.escapeHtml,
      state: environment.stateFor("status").state,
      mutations: environment.stateFor("status").mutations,
    }),
  );
  const goals: ApplicationPorts["goals"] = Object.freeze(
    assembleGoals({
      activeCreation,
      viewUpdates: environment.viewUpdates,
      transportPort: transport,
      $: environment.$,
      t: environment.t,
      escapeHtml: environment.escapeHtml,
      timingPort: timing,
      noticesPort: notices,
      state: environment.stateFor("goals").state,
      mutations: environment.stateFor("goals").mutations,
    }),
  );
  const approvals: ApplicationPorts["approvals"] = Object.freeze(
    assembleApprovals({
      transportPort: transport,
      turnFramesPort: turnFrames,
      viewUpdates: environment.viewUpdates,
      presentation: environment,
      state: environment.stateFor("approvals").state,
      noticesPort: notices,
      activity: {
        ensureActivity: (turnId, root, itemId, standalone) =>
          views.activity.ensureActivity(turnId, root, itemId, standalone),
        setApprovalWaiting: (group, itemId, waiting) => views.activity.setApprovalWaiting(group, itemId, waiting),
      },
      viewportPort: viewport,
      diffForTurn: (turnId) => views.review.diffForTurn(turnId),
      openReviewPanel: (model) => views.panels.openReviewPanel(model),
      mutations: environment.stateFor("approvals").mutations,
    }),
  );
  const models: ApplicationPorts["models"] = Object.freeze(
    assembleModels({
      viewUpdates: environment.viewUpdates,
      transportPort: transport,
      t: environment.t,
      escapeHtml: environment.escapeHtml,
      workspacePreparation: environment.workspacePreparation,
      noticesPort: notices,
      state: environment.stateFor("models").state,
      mutations: environment.stateFor("models").mutations,
    }),
  );
  const uploads: ApplicationPorts["uploads"] = Object.freeze(
    assembleUploads({
      transportPort: transport,
      drafts: environment.drafts,
      viewUpdates: environment.viewUpdates,
      $: environment.$,
      t: environment.t,
      imagesPort: images,
      noticesPort: notices,
      projectsPort: projects,
      activeCreation,
      state: environment.stateFor("uploads").state,
      mutations: environment.stateFor("uploads").mutations,
    }),
  );
  const composer: ApplicationPorts["composer"] = Object.freeze(
    assembleComposer({
      activeCreation,
      transportPort: transport,
      identity: environment.identityKey,
      drafts: environment.drafts,
      mutations: environment.stateFor("composer").mutations,
      state: environment.stateFor("composer").state,
      $: environment.$,
      t: environment.t,
      uploadsPort: uploads,
      statusPort: status,
      deliveryPort: delivery,
      viewUpdates: environment.viewUpdates,
      modelsPort: models,
    }),
  );
  const details: ApplicationPorts["details"] = Object.freeze(
    assembleDetails({
      sessions: environment.sessions,
      transportPort: transport,
      viewUpdates: environment.viewUpdates,
      mutations: environment.stateFor("details").mutations,
      t: environment.t,
      state: environment.stateFor("details").state,
      $: environment.$,
      modelsPort: models,
      clipboardPort: clipboard,
      noticesPort: notices,
    }),
  );
  const views = assembleSessionViews(environment, foundation, models, openFolderPicker);
  return {
    projects,
    history,
    status,
    goals,
    approvals,
    models,
    uploads,
    composer,
    details,
    ...views,
  };
}

function assembleSessionViews(
  environment: ApplicationPorts["environment"],
  foundation: Pick<
    ReturnType<typeof assembleSessionFoundation>,
    "turnFrames" | "identity" | "timing" | "notices" | "transport"
  >,
  models: ApplicationPorts["models"],
  openFolderPicker: ApplicationPorts["workspace"]["openFolderPicker"],
) {
  const { turnFrames, identity, timing, notices, transport } = foundation;
  const activity: ApplicationPorts["activity"] = Object.freeze(
    assembleActivity({
      turnFramesPort: turnFrames,
      renderBatch: environment.renderBatch,
      escapeHtml: environment.escapeHtml,
      shortPath: environment.shortPath,
      identityPort: identity,
      timingPort: timing,
      state: environment.stateFor("activity").state,
      mutations: environment.stateFor("activity").mutations,
    }),
  );
  const usage: ApplicationPorts["usage"] = Object.freeze(
    assembleUsage({
      transportPort: transport,
      $: environment.$,
      t: environment.t,
      i18n: environment.i18n,
      state: environment.stateFor("usage").state,
    }),
  );
  const settings: ApplicationPorts["settings"] = Object.freeze(
    assembleSettings({
      t: environment.t,
      shortPath: environment.shortPath,
      modelsPort: models,
      openUsageSummary: () => panels.openUsageSummary(),
      state: environment.stateFor("settings").state,
    }),
  );
  const panels: ApplicationPorts["panels"] = Object.freeze(
    assemblePanels({
      viewUpdates: environment.viewUpdates,
      mutations: environment.stateFor("panels").mutations,
      t: environment.t,
      shortPath: environment.shortPath,
      $: environment.$,
      state: environment.stateFor("panels").state,
      noticesPort: notices,
      openFolderPicker,
      settingsPort: settings,
      usagePort: usage,
    }),
  );
  const review: ApplicationPorts["review"] = Object.freeze(
    assembleReview({
      renderBatch: environment.renderBatch,
      $: environment.$,
      escapeHtml: environment.escapeHtml,
      shortPath: environment.shortPath,
      noticesPort: notices,
      panelsPort: panels,
      state: environment.stateFor("review").state,
      mutations: environment.stateFor("review").mutations,
    }),
  );
  const account: ApplicationPorts["account"] = Object.freeze(
    assembleAccount({
      $: environment.$,
      t: environment.t,
      settingsPort: settings,
      modelsPort: models,
      panelsPort: panels,
      usagePort: usage,
      mutations: environment.stateFor("account").mutations,
    }),
  );
  return { activity, usage, settings, panels, review, account };
}
