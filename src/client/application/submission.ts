import { buildComposerInput } from "../../shared/engine/composer-input.js";
import { errorMessage } from "../../shared/errors.js";
import type { DataView } from "../../shared/data-view.js";
import type { SessionSummary } from "../../shared/engine/types.js";
import type { SubmissionPort } from "../contracts/composer-ports.js";
import type { ActiveCreationSession } from "../contracts/session-workspace.js";
import { createCreationInputSubmission } from "./creation-input.js";
import { submitNativeInput } from "./native-submission.js";
import type { FeatureOptions } from "./ports.js";

type SubmissionOptions = FeatureOptions<
  "selection" | "viewUpdates" | "mutations" | "state" | "t" | "$",
  | "transport"
  | "delivery"
  | "suggestions"
  | "models"
  | "composer"
  | "commands"
  | "uploads"
  | "notices"
  | "synchronization"
  | "inputSessions",
  "submission"
> & { activeCreation: ActiveCreationSession };

export function assembleSubmission(options: SubmissionOptions): SubmissionPort {
  const {
    $,
    t,
    state,
    selection,
    transportPort,
    deliveryPort,
    suggestionsPort,
    modelsPort,
    composerPort,
    uploadsPort,
    activeCreation,
  } = options;
  const submitCreation = createCreationInputSubmission(options);
  return {
    async submitPrompt(event, questionAnswer = null) {
      event.preventDefault();
      const creation = activeCreation();
      if (creation && !questionAnswer) {
        await submitCreation(creation);
        return;
      }

      const owner = deliveryPort.pendingMessageOwner();
      if (questionAnswer && (!questionAnswer.threadId || questionAnswer.threadId !== state.active?.id))
        throw new Error(t("workbench.conversationChangedReopenTheQuestionBeforeSubmitting"));
      if (deliveryPort.isSending(owner)) {
        if (questionAnswer) throw new Error(t("workbench.aMessageIsStillBeingSentPleaseWaitAndTry"));
        return;
      }

      suggestionsPort.closeComposerAutocomplete();
      modelsPort.closePermissionMenu();
      const input = $("#prompt");
      const text = questionAnswer ? questionAnswer.text.trim() : input.value.trim();
      const attachments = questionAnswer ? [] : [...state.composerAttachments];
      const skillSelections = questionAnswer ? [] : composerPort.readComposerSkills();
      const content = buildComposerInput(text, attachments);
      const turnId = composerPort.activeTurnId();
      const thread = state.active;
      const button = $("#sendButton");
      const stopRequested = event.submitter === button && button.dataset.submitMode === "stop";
      const canSteer = !turnId || transportPort.canSteerTurn(turnId);
      if (!canSteer && questionAnswer) throw new Error(t("harness.errorBusy"));
      if (stopRequested) {
        if (thread && turnId && button.dataset.turnId === turnId)
          await interruptFromComposer(options, owner, thread.id, turnId);
        return;
      }
      if (!canSteer) return;
      if (!questionAnswer && !attachments.length) {
        const command = runComposerCommand(options, thread, input, text);
        if (command) {
          await command;
          return;
        }
      }
      const generation = selection.current;
      if ((!content.length && !turnId) || (!questionAnswer && !uploadsPort.composerAttachmentsReady())) return;
      return submitNativeInput(options, {
        input,
        text,
        attachments,
        skillSelections,
        content,
        turnId,
        thread,
        owner,
        generation,
        questionAnswer: Boolean(questionAnswer),
      });
    },
  };
}

async function interruptFromComposer(
  { deliveryPort, transportPort, noticesPort, state }: SubmissionOptions,
  owner: string,
  threadId: string,
  turnId: string,
) {
  const token = Symbol();
  deliveryPort.lock(owner, token);
  try {
    await transportPort.rpc("turn/interrupt", { threadId, turnId });
  } catch (error) {
    if (state.active?.id === threadId) noticesPort.addPersistentError(errorMessage(error));
  } finally {
    deliveryPort.releasePromptSubmission(token);
  }
}

function runComposerCommand(
  { commandsPort, composerPort, noticesPort, viewUpdates, state }: SubmissionOptions,
  thread: DataView<SessionSummary> | null,
  input: HTMLTextAreaElement,
  text: string,
): true | Promise<void> | undefined {
  const report = (error: unknown) => noticesPort.addPersistentError(errorMessage(error));
  const clear = () => {
    input.value = "";
    viewUpdates.request("composerLayout");
  };
  const goal = commandsPort.parseGoalCommand(text);
  if (goal)
    return commandsPort
      .submitGoalCommand(thread, goal)
      .then(() => {
        if (thread?.id)
          composerPort.composerHistory.record({ text, mentions: state.composerMentions, attachments: [] });
      })
      .catch(report);
  const native = commandsPort.parseNativeSlashCommand(text);
  if (native) return commandsPort.submitNativeSlashCommand(thread, native).then(clear).catch(report);
  const local = commandsPort.parseLocalSlashCommand(text);
  if (local) {
    commandsPort.handleLocalSlashCommand(local);
    clear();
    return true;
  }
}
