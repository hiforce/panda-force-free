import { CreationApiError } from "../creation/api.js";
import { DocumentApiError } from "../documents/api.js";
import { errorText } from "../i18n/index.js";
import { errorMessage } from "../../shared/errors.js";
import type { CommandsPort, ComposerPort, EnvironmentPort, UploadsPort } from "../contracts/features.js";
import type { StateReader } from "../contracts/ownership.js";
import type { CreationSessionDomain } from "../contracts/session-workspace.js";

interface CreationInputOptions extends Pick<EnvironmentPort, "$" | "t" | "viewUpdates"> {
  state: Pick<StateReader<"submission">, "active" | "composerAttachments">;
  composerPort: Pick<ComposerPort, "readComposerSkills" | "saveComposerDraft" | "syncComposerSubmitState">;
  commandsPort: Pick<CommandsPort, "parseGoalCommand" | "submitGoalCommand">;
  uploadsPort: Pick<UploadsPort, "composerAttachmentsReady">;
}

/** Creation consumes its own draft and refuses concurrent submissions for the same task. */
export function createCreationInputSubmission({
  $,
  t,
  state,
  viewUpdates,
  composerPort,
  commandsPort,
  uploadsPort,
}: CreationInputOptions) {
  const domainSending = new Set<string>();
  return async function submitCreation(creation: CreationSessionDomain) {
    if (domainSending.has(creation.key) || !uploadsPort.composerAttachmentsReady()) return;
    const key = creation.key,
      generation = creation.workspaceGeneration,
      text = $("#prompt").value.trim(),
      attachments = [...state.composerAttachments],
      selections = composerPort.readComposerSkills();
    const hasDraft = Boolean(text || attachments.length);
    if (hasDraft ? creation.executorPicker.blocksSubmission() : !creation.running) return;
    domainSending.add(key);
    const current = () => creation.key === key && creation.workspaceGeneration === generation;
    try {
      creation.reportSubmissionError();
      const goalCommand = !attachments.length ? commandsPort.parseGoalCommand(text) : null;
      if (goalCommand) {
        await commandsPort.submitGoalCommand(state.active, goalCommand, { preserveDraft: true });
        if (current() && $("#prompt").value.trim() === text) {
          $("#prompt").value = "";
          composerPort.saveComposerDraft(key);
          viewUpdates.request("composerLayout");
        }
      } else if (!text && !attachments.length) await creation.stop();
      else {
        await creation.submit({ text, attachments, selections });
      }
    } catch (error) {
      if (!current()) return;
      creation.reportSubmissionError(
        error instanceof CreationApiError || error instanceof DocumentApiError
          ? errorText(error.payload, t, "creation.taskActionFailed")
          : error instanceof TypeError || (error instanceof DOMException && error.name === "TimeoutError")
            ? t("creation.taskActionFailed")
            : errorMessage(error),
      );
    } finally {
      domainSending.delete(key);
      composerPort.syncComposerSubmitState();
    }
  };
}
