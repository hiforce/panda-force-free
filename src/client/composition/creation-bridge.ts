import type { CreationWorkspaceBridge } from "../creation/session-port.js";
import type {
  ComposerPort,
  GoalsPort,
  MessagesPort,
  ModelsPort,
  TimelinePort,
  ViewportPort,
} from "../contracts/features.js";

interface CreationBridgeOptions {
  cwd(): string;
  composer: Pick<
    ComposerPort,
    | "acceptCreationSubmission"
    | "focusComposerInput"
    | "getComposerDraft"
    | "readComposerSkills"
    | "restoreComposerDraft"
    | "saveComposerDraft"
    | "selectComposerSkill"
    | "setComposerDraft"
  >;
  controls: ModelsPort["sessionControlView"];
  openGoal: GoalsPort["openGoalDialog"];
  clear: TimelinePort["clearConversationRuntime"];
  render: MessagesPort["upsertItem"];
  viewport: Pick<ViewportPort, "preserveReadingPosition" | "resetAutoScroll" | "setConversationMode">;
  requestProjection(target: "sessionWorkspace" | "goals" | "composerSubmit" | "composerPlaceholder"): void;
}

export function createCreationBridge({
  cwd,
  composer,
  controls,
  openGoal,
  clear,
  render,
  viewport,
  requestProjection,
}: CreationBridgeOptions): CreationWorkspaceBridge {
  return {
    controls,
    openGoal: (draft) => openGoal(undefined, draft),
    cwd,
    clear,
    restoreDraft: () => composer.restoreComposerDraft(),
    resetDraft(key) {
      composer.setComposerDraft(key, {
        text: "",
        attachments: [],
        mentions: [],
        skills: [],
        creationSkillsVersion: 1,
      });
      composer.restoreComposerDraft();
    },
    focusInput: () => composer.focusComposerInput(),
    saveDraft: (scope) => composer.saveComposerDraft(scope),
    accepted: (scope, nextScope, prompt, materialIds, selections) =>
      composer.acceptCreationSubmission(scope, nextScope, prompt, materialIds, selections),
    seedDraft(key, text, selections, allowEmpty = false) {
      const draft = composer.getComposerDraft();
      if (draft?.skills !== undefined && (!allowEmpty || draft.text || draft.attachments.length || draft.skills.length))
        return;
      composer.setComposerDraft(key, {
        text: draft?.text || text,
        attachments: draft?.attachments || [],
        mentions: [],
        skills: [...selections],
        creationSkillsVersion: 1,
      });
      composer.restoreComposerDraft();
    },
    render,
    preserve: (update) => viewport.preserveReadingPosition(update),
    reset(discovery = false) {
      viewport.setConversationMode(discovery ? "discovery" : "conversation");
      viewport.resetAutoScroll();
    },
    changed() {
      requestProjection("sessionWorkspace");
      requestProjection("goals");
      requestProjection("composerSubmit");
      requestProjection("composerPlaceholder");
    },
    selections: () => composer.readComposerSkills(),
    selectSkill: (selection) => composer.selectComposerSkill(selection),
  };
}
