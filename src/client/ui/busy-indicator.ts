import type { MessageId, Translate } from "../../shared/i18n/messages.js";
import { messageHtml } from "../i18n/index.js";

export const busyIndicator = '<span class="busy-indicator" aria-hidden="true"></span>';

export function busyStatus(t: Translate, label: MessageId) {
  return busyIndicator + messageHtml(label, undefined, t);
}
