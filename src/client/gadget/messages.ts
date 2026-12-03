import type { Translate, MessageId } from "../../shared/i18n/messages.js";
import type strings from "../../shared/i18n/locales/en/gadget.json";
export type GadgetMessage = keyof typeof strings;
export const gadgetMessageId = (key: GadgetMessage): MessageId => ("gadget." + key) as MessageId;
export const gt = (t: Translate, key: GadgetMessage) => t(gadgetMessageId(key));
