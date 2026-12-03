import type { Translate } from "../../shared/i18n/messages.js";
import type { SessionSettingsDialogOptions } from "../contracts/session-workspace.js";
import { setOpaqueText } from "../i18n/index.js";
import type { createRuntimeModelField } from "../runtime-models/model-field.js";

type RuntimeField = ReturnType<typeof createRuntimeModelField>;

/** Each opening owns its pending settings write, feedback and controls. */
export function createRuntimeSettingsSubmission({
  dialog,
  t,
  readSessionId,
  apply,
  close,
}: {
  dialog: HTMLDialogElement;
  t: Translate;
  readSessionId(): string;
  apply: SessionSettingsDialogOptions["applyRuntimeModel"];
  close(): void;
}) {
  let opening = 0;
  let saving = false;

  function showError(message: string) {
    const notice = dialog.querySelector<HTMLElement>("[data-settings-submit-error]");
    if (!notice) return;
    notice.hidden = !message;
    setOpaqueText(notice, message);
  }
  return {
    reset() {
      opening++;
      saving = false;
    },
    async submit(field: RuntimeField, sessionId: string) {
      if (saving) return;
      const revision = opening;
      showError("");
      const runtime = field.runtime();
      if (!field.ready() || !runtime || !apply) {
        showError(t("harness.selectionError"));
        return;
      }
      const button = dialog.querySelector<HTMLButtonElement>('button[type="submit"]')!;
      saving = true;
      field.setLocked(true);
      button.disabled = true;
      try {
        await apply(sessionId, field.read(), runtime);
        if (revision === opening) close();
      } catch (error) {
        if (dialog.open && revision === opening && readSessionId() === sessionId)
          showError(error instanceof Error ? error.message : String(error));
      } finally {
        if (revision === opening) {
          saving = false;
          field.setLocked(false);
          if (dialog.open) button.disabled = !field.ready();
        }
      }
    },
  };
}
