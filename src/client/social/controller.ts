import type { Translate } from "../../shared/i18n/messages.js";
import { AccountEditor } from "../accounts/controller.js";
import { closestElement } from "../core/dom.js";
import { ModalDialog } from "../ui/modal-dialog.js";
import { createSocialPublicationSession } from "./workspace-session.js";
import { SocialPublicationView } from "./workspace-view.js";

/** Keeps the dialog shell and opener stable across publication workspaces. */
export function createSocialWorkspace(t: Translate) {
  const modal = new ModalDialog("delivery-dialog social-dialog", { id: "socialPublicationDialog" });
  const dialog = modal.element;
  dialog.setAttribute("aria-labelledby", "socialTitle");
  const editor = new AccountEditor(t);
  let active: ReturnType<typeof createSocialPublicationSession> | undefined;

  function close() {
    active?.close();
    active = undefined;
    editor.close();
    if (!dialog.open) return;
    modal.close();
    modal.restoreFocus();
  }

  modal.interceptCancel(close);
  dialog.addEventListener("change", () => active?.syncControls());
  dialog.addEventListener("input", () => active?.syncControls());
  dialog.addEventListener("click", ({ target }) => {
    const button = closestElement("button[data-social-action]", target);
    if (!button || button.disabled) return;
    const action = button.dataset.socialAction!;
    if (action === "close") close();
    else void active?.run(action, button);
  });
  return {
    close,
    open(spaceId: string, variantId: string, title: string) {
      close();
      const view = new SocialPublicationView(dialog, t, title);
      active = createSocialPublicationSession({ spaceId, variantId, view, editor, t });
      modal.show();
      void active.start();
    },
  };
}
