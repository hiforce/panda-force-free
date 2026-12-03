import type { MessageId, Translate } from "../../shared/i18n/messages.js";
import { localizeAttribute, localizeText, setOpaqueText } from "../i18n/index.js";

type LocalizedNotice = { id: MessageId; t: Translate };

export function renderNoticeBanner(
  element: HTMLElement | null,
  message: string | LocalizedNotice,
  { error, hideWhenEmpty = false }: { error?: boolean; hideWhenEmpty?: boolean } = {},
) {
  if (!element) return;
  if (typeof message === "string") setOpaqueText(element, message);
  else localizeText(element, message.id, undefined, message.t);
  if (hideWhenEmpty) element.hidden = message === "";
  if (error !== undefined) element.dataset.error = String(error);
}

export function bindNoticeDismiss(button: HTMLButtonElement, t: Translate, dismiss: () => void) {
  localizeAttribute(button, "aria-label", "workbench.dismissError", undefined, t);
  localizeAttribute(button, "title", "workbench.dismissError", undefined, t);
  button.onclick = dismiss;
}
