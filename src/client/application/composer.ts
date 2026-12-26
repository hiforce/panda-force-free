import { localizeAttribute, setMessageHtml } from "../i18n/index.js";

import { codexIcon } from "../core/codex-icons.js";
import { CreationSkills } from "../creation/skills.js";
import { composerSkillButton } from "../composer/composer-skill-button.js";
import { DOCUMENT_CREATION_CAPABILITIES } from "../../shared/creation/contracts.js";
import { canonicalData } from "../../shared/read-model.js";
import { createComposerDisclosure } from "../composer/message-composer-disclosure.js";
import { parseWorkbenchRoute } from "../navigation/workbench-route.js";
import { creationSessionRoute } from "../navigation/creation-session-route.js";
import { selectCreationSkill } from "../creation-drafts/store.js";
import { busyIndicator } from "../ui/busy-indicator.js";
import type { CreationSkillSelection } from "../../shared/creation/contracts.js";
import type { ComposerPort } from "../contracts/composer-ports.js";
import type { ActiveCreationSession } from "../contracts/session-workspace.js";
import { createComposerDraftSession } from "./composer-draft-session.js";
import type { FeatureOptions } from "./ports.js";

type ComposerOptions = FeatureOptions<
  "drafts" | "mutations" | "state" | "$" | "t" | "viewUpdates" | "identity",
  "uploads" | "status" | "delivery" | "models" | "transport",
  "composer"
> & { activeCreation: ActiveCreationSession };

export function assembleComposer(options: ComposerOptions): ComposerPort {
  const {
    mutations,
    state,
    $,
    t,
    uploadsPort,
    statusPort,
    deliveryPort,
    viewUpdates,
    modelsPort,
    activeCreation,
    transportPort,
  } = options;
  const initialRoute = parseWorkbenchRoute();
  const disclosure = createComposerDisclosure(
    $("#composer"),
    t,
    options.identity,
    creationSessionRoute()?.key ||
      state.active?.id ||
      (initialRoute.page === "task" ? initialRoute.id : "new:" + (state.newSessionProjectId || "personal")),
  );
  $("#composer").addEventListener("composer:visibility-changed", () => resizePrompt());
  const draftSession = createComposerDraftSession(options, {
    scopeChanged: disclosure.setScope,
    restored() {
      renderComposerSkills();
      uploadsPort.renderComposerAttachments();
      resizePrompt();
    },
  });
  const renderComposerSkills = mountComposerSkillPicker(
    options,
    draftSession.persistComposerDraft,
    syncComposerSubmitState,
  );
  let promptComposing = false;

  function activeTurnId() {
    const creation = activeCreation();
    if (creation) return creation.running ? creation.key : "";
    return statusPort.sessionRuntime.activeTurnId(state.active);
  }
  function canQueuePrompt() {
    if (creationSessionRoute()) return !activeCreation()?.executorPicker.blocksSubmission();
    return !transportPort.harnessManaged();
  }
  function syncQueueButton() {
    const queue = $("#queueButton");
    if (queue)
      queue.disabled =
        !canQueuePrompt() ||
        (!$("#prompt").value.trim() && !state.composerAttachments.length) ||
        !uploadsPort.composerAttachmentsReady() ||
        promptComposing ||
        deliveryPort.isSending(deliveryPort.pendingMessageOwner());
  }
  function syncComposerSubmitState() {
    disclosure.refresh();
    syncQueueButton();
    const button = $("#sendButton");
    if (!button) return;
    const turnId = activeTurnId();
    button.dataset.turnId = turnId;
    const creation = activeCreation();
    const sending = creation?.sending ?? deliveryPort.isSending(deliveryPort.pendingMessageOwner());
    const waitingForTurn = Boolean(turnId && !creation && !transportPort.canSteerTurn(turnId));
    const hasDraft = Boolean($("#prompt").value.trim() || state.composerAttachments.length);
    creation?.observeDraft(hasDraft);
    const wait = $("#composerTurnWait");
    const showWait = waitingForTurn && hasDraft;
    if (wait.hidden === showWait) {
      wait.hidden = !showWait;
      if (showWait) $("#prompt").setAttribute("aria-describedby", wait.id);
      else $("#prompt").removeAttribute("aria-describedby");
    }
    const needsExecutor = (hasDraft || !turnId) && creation?.executorPicker.blocksSubmission();
    button.disabled = sending || Boolean(needsExecutor) || (!waitingForTurn && !uploadsPort.composerAttachmentsReady());
    if (sending) button.setAttribute("aria-busy", "true");
    else button.removeAttribute("aria-busy");
    const mode = sending ? "sending" : turnId ? (!waitingForTurn && hasDraft ? "steer" : "stop") : "send",
      label =
        mode === "sending"
          ? creation
            ? "creation.creating"
            : "common.sending"
          : mode === "stop"
            ? "common.stop"
            : mode === "steer"
              ? creation
                ? "creation.updateTask"
                : "sessions.steer"
              : "common.sendMessage";
    // Preserve the pressed element when polling refreshes an unchanged control.
    if (button.dataset.submitMode !== mode || !button.firstElementChild)
      setMessageHtml(button, sending ? busyIndicator : codexIcon(mode === "stop" ? "square" : "arrowUp"));
    button.dataset.submitMode = mode;
    button.classList.toggle("stop", mode === "stop");
    button.classList.toggle("steer", mode === "steer");
    localizeAttribute(button, "title", label, undefined, t);
    localizeAttribute(button, "aria-label", label, undefined, t);
  }
  function setActiveTurnId(turnId = "") {
    const threadId = state.active?.id,
      previous = statusPort.sessionRuntime.get(threadId)?.turn;
    if (!threadId) return;
    if (turnId)
      statusPort.updateThreadListActivity(threadId, { status: { type: "active" }, turnId, turnStatus: "inProgress" });
    else if (previous?.status === "inProgress")
      statusPort.updateThreadListActivity(threadId, {
        status: { type: "idle" },
        turnId: previous.id,
        turnStatus: "interrupted",
        completed: true,
      });
    syncComposerSubmitState();
  }
  function syncTurnRuntime(turn: Parameters<ComposerPort["syncTurnRuntime"]>[0]) {
    if (state.active) statusPort.sessionRuntime.observeTurn(state.active.id, turn, state.active.turns.at(-1)?.id);
    syncComposerSubmitState();
  }
  function resizePrompt() {
    const e = $("#prompt");
    e.style.height = "auto";
    // The shared stylesheet bounds input growth against the viewport.
    e.style.height = e.scrollHeight + "px";
    syncComposerSubmitState();
  }
  function setComposing(value: unknown) {
    promptComposing = Boolean(value);
  }

  function setPlanMode(active: boolean) {
    mutations.set("planMode", Boolean(active));
    viewUpdates.request("composerPlaceholder");
    modelsPort.syncPermissionControl();
  }
  return {
    ...draftSession,
    selectComposerSkill(selection: CreationSkillSelection) {
      mutations.set("composerSkills", selectCreationSkill(canonicalData(state.composerSkills), selection));
      renderComposerSkills();
      draftSession.persistComposerDraft();
      resizePrompt();
    },
    readComposerSkills: () => canonicalData(state.composerSkills),
    renderComposerSkills,
    setPlanMode,
    setComposing,
    canQueuePrompt,
    syncQueueButton,
    syncComposerSubmitState,
    focusComposerInput: disclosure.focusInput,
    resizePrompt,
    syncTurnRuntime,
    get promptComposing() {
      return promptComposing;
    },
    activeTurnId,
    setActiveTurnId,
  };
}

type SkillPickerPorts = Pick<ComposerOptions, "$" | "t" | "state" | "mutations" | "viewUpdates">;

function mountComposerSkillPicker(
  { $, t, state, mutations, viewUpdates }: SkillPickerPorts,
  persistDraft: () => void,
  changed: () => void,
) {
  let skills: CreationSkills | null = null;
  const control = $("#composerSkillControl");
  setMessageHtml(control, composerSkillButton(t, "data-session-skills"));

  function picker() {
    return (skills ??= new CreationSkills(
      $("#composerSkills"),
      t,
      state.composerSkills,
      DOCUMENT_CREATION_CAPABILITIES,
      () => {
        mutations.set("composerSkills", skills?.read() || []);
        persistDraft();
        changed();
        viewUpdates.request("workbench");
      },
      () => {
        // The picker reports load failures and offers retry in its own view.
      },
      "composer",
    ));
  }
  control.onclick = () => picker().browse($('[data-composer-control="add"]'));
  $("#composer").addEventListener("composer:browse-skills", () => control.click());
  return () => {
    if (skills) skills.setSelected(state.composerSkills);
    else if (state.composerSkills.length) picker();
  };
}
