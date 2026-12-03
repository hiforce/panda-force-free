import type { DataView } from "../../shared/read-model.js";
import type { SessionSummary } from "../../shared/engine/types.js";
import type { StateOwner } from "../contracts/state-grants.js";
import { createComposerDrafts } from "../composer/draft-repository.js";
import { escapeHtml } from "../../shared/html.js";
import { hydrateCodexIcons } from "../ui/hydrate-codex-icons.js";
import { getBrowserI18n, setMessageHtml } from "../i18n/index.js";
import { pandaInterfaceMark } from "../startup/panda-brand.js";
import { storage, STORAGE_KEYS } from "../core/storage.js";
import { createLatestRequestGate } from "../core/request-generation.js";
import { getWorkspacePreparation } from "../startup/workspace-preparation.js";
import { requireElement } from "../core/dom.js";
import { createConfigurationReadiness } from "./configuration-readiness.js";
import { createProjectionUpdates } from "./projection-updates.js";
import { createRenderBatch } from "./render-batch.js";
import { createSessionState } from "./session-state.js";
import { createInitialState } from "./initial-state.js";
import { createStateDomains } from "./state-domains.js";
import { creationSessionRoute } from "../navigation/creation-session-route.js";

// Creates domain stores, scoped capabilities, localization and initial shell assets.
export function assembleEnvironment() {
  const $ = requireElement;
  const i18n = getBrowserI18n();
  const t = i18n.t;
  const workspacePreparation = getWorkspacePreparation();
  const initialState = createInitialState();
  initialState.newSessionProjectId = new URL(location.href).searchParams.get("project") || null;
  initialState.permissionMode = storage.get(STORAGE_KEYS.permissionMode) || "default";
  initialState.permissionVisibility.fullAccess = storage.get(STORAGE_KEYS.permissionFullAccess) !== "false";
  const configurationReadiness = createConfigurationReadiness();
  const { requests: viewUpdates, attach: attachProjectionUpdates } = createProjectionUpdates();
  const renderBatch = createRenderBatch();
  const selection = createLatestRequestGate();
  const stateDomains = createStateDomains(initialState);
  const state = stateDomains.scope("environment").state;
  const stateFor = <Owner extends StateOwner>(owner: Owner) => stateDomains.scope(owner);
  function titleOf(thread: DataView<SessionSummary>) {
    return (thread.name || thread.preview || "Untitled session").replace(/\s+/g, " ").trim().slice(0, 110);
  }
  function shortPath(path = "") {
    const home = state.config.home;
    return home && path.startsWith(home) ? "~" + path.slice(home.length) : path;
  }
  const sessions = createSessionState({
    state: stateDomains.scope("sessionStore").state,
    mutations: stateDomains.scope("sessionStore").mutations,
  });
  const composerState = stateDomains.scope("composer").state;
  const drafts = createComposerDrafts({
    getActiveThreadId: () => creationSessionRoute()?.key || composerState.active?.id,
    getNewDraftKey: () =>
      "__new__:project:" +
      (composerState.newSessionProjectId || "unassigned") +
      ":" +
      (composerState.projectless
        ? "projectless"
        : composerState.workspaceContext?.cwd || composerState.config.defaultCwd || "default"),
    getLegacyNewDraftKey: () =>
      creationSessionRoute() || composerState.newSessionProjectId
        ? null
        : "__new__:" +
          (composerState.projectless
            ? "projectless"
            : composerState.workspaceContext?.cwd || composerState.config.defaultCwd || "default"),
    migrateLegacyGlobalDraft: () => !creationSessionRoute() && !composerState.newSessionProjectId,
    getDraftSnapshot: () => ({
      text: $("#prompt").value,
      mentions: [...composerState.composerMentions],
      attachments: [...composerState.composerAttachments],
      skills: [...composerState.composerSkills],
      ...(creationSessionRoute() ? { creationSkillsVersion: 1 as const } : {}),
    }),
  });
  // Seed the static shell before route rendering replaces its empty-state DOM.
  hydrateCodexIcons();
  setMessageHtml($("#windowCodexMark"), pandaInterfaceMark("window-panda-mark"));
  setMessageHtml($("#emptyCodexMark"), pandaInterfaceMark("empty-panda-mark"));
  return {
    drafts,
    identityKey: globalThis.__pandaForceIdentityKey,
    sessions,
    i18n,
    $,
    t,
    configurationReadiness,
    viewUpdates,
    attachProjectionUpdates,
    renderBatch,
    selection,
    stateDomains,
    stateFor,
    escapeHtml,
    shortPath,
    workspacePreparation,
    titleOf,
  };
}
