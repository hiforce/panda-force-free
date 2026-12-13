import type { MessageId } from "../../shared/i18n/messages.js";
import { localizeText } from "../i18n/index.js";
import { ModalDialog } from "./modal-dialog.js";

let cancelActiveConfirmation: (() => void) | null = null;
let confirmationSequence = 0;

interface ConfirmationOptions {
  title: MessageId;
  message: MessageId;
  values?: Record<string, unknown>;
  reviewText?: string;
  detailMessage?: MessageId;
  detailValues?: Record<string, unknown>;
  confirmText?: MessageId;
  confirmTone?: "primary" | "danger";
  cancelText?: MessageId;
  returnFocus?: Element | (() => Element | null) | null;
  signal?: AbortSignal;
}

// Confirmation state belongs to this dialog, separate from application data.
export function confirmAction({
  title,
  message,
  confirmText = "common.confirm",
  confirmTone = "danger",
  cancelText = "common.cancel",
  values,
  reviewText,
  detailMessage,
  detailValues,
  returnFocus = document.activeElement,
  signal,
}: ConfirmationOptions) {
  if (signal?.aborted) return Promise.resolve(false);
  cancelActiveConfirmation?.();
  return new Promise<boolean>((resolve) => {
    const modal = new ModalDialog("workbench-dialog confirmation-dialog");
    const { element: dialog } = modal;
    dialog.setAttribute("role", "alertdialog");
    dialog.setAttribute("aria-modal", "true");
    const id = `confirmation-${++confirmationSequence}`;
    dialog.setAttribute("aria-labelledby", id + "-title");
    dialog.setAttribute("aria-describedby", id + "-message");
    const brand = document.createElement("span");
    brand.className = "confirmation-brand";
    localizeText(brand, "common.pandaforce", undefined);
    const heading = document.createElement("h2");
    heading.id = id + "-title";
    localizeText(heading, title, values);
    const description = document.createElement("p");
    description.id = id + "-message";
    localizeText(description, message, values);
    const form = document.createElement("form");
    form.className = "confirmation-actions";
    const cancel = document.createElement("button");
    cancel.type = "submit";
    cancel.className = "wb-button";
    localizeText(cancel, cancelText, values);
    cancel.autofocus = true;
    const accept = document.createElement("button");
    accept.type = "submit";
    accept.className = "wb-button " + confirmTone;
    localizeText(accept, confirmText, values);
    form.append(cancel, accept);
    dialog.append(brand, heading, description);
    if (detailMessage) {
      const detail = document.createElement("p");
      detail.className = "confirmation-detail";
      detail.id = id + "-detail";
      localizeText(detail, detailMessage, detailValues);
      dialog.setAttribute("aria-describedby", description.id + " " + detail.id);
      dialog.append(detail);
    }
    if (reviewText !== undefined) {
      const review = document.createElement("pre");
      review.className = "confirmation-review";
      review.dir = "ltr";
      review.dataset.i18nIgnore = "";
      review.textContent = reviewText;
      dialog.append(review);
    }
    dialog.append(form);
    let settled = false;
    function finish(accepted = false) {
      if (settled) return;
      settled = true;
      signal?.removeEventListener("abort", dismiss);
      if (cancelActiveConfirmation === dismiss) cancelActiveConfirmation = null;
      modal.close();
      dialog.remove();
      modal.restoreFocus();
      resolve(accepted);
    }
    const dismiss = () => finish(false);
    cancelActiveConfirmation = dismiss;
    form.onsubmit = (event) => {
      event.preventDefault();
      finish(event.submitter === accept);
    };
    modal.interceptCancel(dismiss);
    dialog.addEventListener("close", dismiss);
    dialog.addEventListener("keydown", (event) => event.stopPropagation());
    modal.dismissBackdrop(dismiss);
    signal?.addEventListener("abort", dismiss, { once: true });
    modal.show({ returnFocus, initialFocus: cancel });
  });
}
