import type { MessageId, Translate } from "../../shared/i18n/messages.js";
import { localizeText } from "../i18n/index.js";
import { clearMessageBinding } from "../i18n/bindings.js";

interface PanelStatusAction {
  label: MessageId;
  run(): void;
}

export function renderPanelStatus(
  container: HTMLElement,
  message: MessageId,
  t: Translate,
  { role = "status", action }: { role?: "status" | "alert"; action?: PanelStatusAction } = {},
): HTMLButtonElement | null {
  const document = container.ownerDocument;
  const notice = document.createElement("p");
  notice.setAttribute("role", role);
  localizeText(notice, message, undefined, t);
  clearMessageBinding(container);
  container.replaceChildren(notice);
  if (!action) return null;
  const button = document.createElement("button");
  button.type = "button";
  button.className = "wb-button";
  localizeText(button, action.label, undefined, t);
  button.onclick = action.run;
  container.append(button);
  return button;
}
