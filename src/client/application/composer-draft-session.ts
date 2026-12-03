import { attachmentsFromInput, composerTextFromInput } from "../../shared/engine/composer-input.js";
import type { CreationSkillSelection } from "../../shared/creation/contracts.js";
import { sessionSkillsFromInput } from "../../shared/session-skills.js";
import { canonicalData } from "../../shared/read-model.js";
import { creationSessionRoute } from "../navigation/creation-session-route.js";
import { creationDraftAfterAcknowledgement } from "../creation/submitted-draft.js";
import type { FeatureOptions } from "./ports.js";

type DraftSessionPorts = FeatureOptions<"drafts" | "mutations" | "state" | "$", never, "composer">;

/** Owns draft recovery and receipts for the currently routed composer. */
export function createComposerDraftSession(
  { drafts, mutations, state, $ }: DraftSessionPorts,
  { scopeChanged, restored }: { scopeChanged(scope: string): void; restored(): void },
) {
  const {
    composerHistory,
    loadComposerHistory,
    persistComposerDraft,
    clearComposerDraft,
    getComposerDraft,
    setComposerDraft,
  } = drafts;

  function saveComposerDraft(scope?: string) {
    if (scope) {
      setComposerDraft(scope, {
        text: $("#prompt").value,
        mentions: canonicalData(state.composerMentions),
        attachments: canonicalData(state.composerAttachments),
        skills: canonicalData(state.composerSkills),
        ...(scope.startsWith("creation:") ? { creationSkillsVersion: 1 } : {}),
      });
      return;
    }
    persistComposerDraft();
  }
  function restoreComposerDraft() {
    scopeChanged(creationSessionRoute()?.key || state.active?.id || "new:" + (state.newSessionProjectId || "personal"));
    composerHistory.setReplay(
      (state.active?.turns || []).flatMap((turn) =>
        (turn.items || [])
          .filter((item) => item.type === "userMessage")
          .map((item) => ({
            text: composerTextFromInput(item.content),
            attachments: attachmentsFromInput(item.content),
          })),
      ),
    );
    const creation = creationSessionRoute();
    let draft = getComposerDraft();
    // Old acknowledgements left a skill-only draft indistinguishable from a new selection.
    if (creation && draft && !draft.creationSkillsVersion && !draft.text.trim() && !draft.attachments.length) {
      draft = { ...draft, creationSkillsVersion: 1, skills: [] };
      setComposerDraft(creation.key, draft);
    }
    $("#prompt").value = draft?.text || "";
    mutations.set("composerMentions", draft?.mentions || []);
    mutations.set("composerAttachments", [...(draft?.attachments || [])]);
    const previousInput = (state.active?.turns || [])
      .flatMap((turn) => turn.items || [])
      .filter((item) => item.type === "userMessage")
      .at(-1)?.content;
    mutations.set("composerSkills", [
      ...(draft?.skills ?? (creation ? [] : sessionSkillsFromInput(previousInput).map((skill) => skill.selection))),
    ]);
    restored();
  }
  function clearDraft(threadId: string, submittedSkills: readonly CreationSkillSelection[] = []) {
    if (state.active?.id === threadId && ($("#prompt").value || state.composerAttachments.length)) {
      persistComposerDraft();
      return;
    }
    const selected = state.active?.id === threadId ? state.composerSkills : submittedSkills;
    clearComposerDraft(threadId);
    // Empty selections are an explicit override of skills on older messages.
    setComposerDraft(threadId, { text: "", mentions: [], attachments: [], skills: [...selected] });
  }
  return {
    acceptCreationSubmission(
      scope: string,
      nextScope: string,
      prompt: string,
      materialIds: readonly string[],
      selections?: readonly CreationSkillSelection[],
    ) {
      const current = creationSessionRoute()?.key === scope;
      if (current) persistComposerDraft();
      const draft = getComposerDraft(scope);
      if (!draft) return;
      const next = creationDraftAfterAcknowledgement(draft, prompt, materialIds, selections);
      const existing = nextScope === scope ? null : getComposerDraft(nextScope);
      const occupied = Boolean(existing?.text || existing?.attachments.length || existing?.skills?.length);
      setComposerDraft(
        scope,
        nextScope === scope || occupied
          ? next
          : { text: "", mentions: [], attachments: [], skills: [], creationSkillsVersion: 1 },
      );
      if (nextScope !== scope && !occupied) setComposerDraft(nextScope, next);
      if (current) restoreComposerDraft();
    },
    saveComposerDraft,
    restoreComposerDraft,
    persistComposerDraft,
    composerHistory,
    getComposerDraft,
    setComposerDraft,
    loadComposerHistory,
    clearComposerDraft: clearDraft,
  };
}
