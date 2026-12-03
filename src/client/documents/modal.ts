import type { Translate } from "../../shared/i18n/messages.js";
import { escapeHtml as e } from "../../shared/html.js";
import { setMessageHtml, messageHtml, errorText } from "../i18n/index.js";

import { DocumentApiError } from "./api.js";
import { ModalDialog } from "../ui/modal-dialog.js";

/** Owns form and focus lifetime; feature navigation can close it without accepting a stale response. */
export class DocumentModal {
  readonly element: HTMLDialogElement;
  private readonly modal: ModalDialog;
  private epoch = 0;
  private settle: (() => void) | null = null;
  constructor(
    private t: Translate,
    id = "documentDialog",
  ) {
    this.modal = new ModalDialog("workbench-dialog document-dialog", { id });
    this.element = this.modal.element;
    this.modal.interceptCancel(() => this.close());
  }
  close() {
    this.epoch++;
    const settle = this.settle;
    this.settle = null;
    this.modal.close();
    this.element.replaceChildren();
    settle?.();
  }
  form<T>(
    title: string,
    body: string,
    submitLabel: string,
    submit: (fields: Record<string, string>) => Promise<T>,
    options: { canSubmit?(): boolean; tone?: "primary" | "danger" } = {},
  ): Promise<T | null> {
    this.close();
    const epoch = this.epoch;
    const previous = document.activeElement;
    setMessageHtml(
      this.element,
      `<header><h2>${e(title)}</h2><button type="button" class="wb-button" data-doc-close>${messageHtml("documents.close", undefined, this.t)}</button></header><form class="document-form">${body}<p class="document-form-error" role="alert" hidden></p><footer><button type="submit" class="wb-button ${options.tone === "danger" ? "danger" : "primary"}">${e(submitLabel)}</button></footer></form>`,
    );
    const form = this.element.querySelector<HTMLFormElement>("form")!;
    const button = form.querySelector<HTMLButtonElement>('[type="submit"]')!;
    const error = form.querySelector<HTMLElement>(".document-form-error")!;
    button.disabled = !!options.canSubmit && !options.canSubmit();
    this.element.querySelector<HTMLButtonElement>("[data-doc-close]")!.onclick = () => this.close();
    return new Promise((resolve) => {
      let result: T | null = null;
      this.settle = () => {
        this.modal.restoreFocus();
        resolve(result);
      };
      form.onsubmit = async (event) => {
        event.preventDefault();
        if (button.disabled || (options.canSubmit && !options.canSubmit())) return;
        button.disabled = true;
        error.hidden = true;
        const fields = Object.fromEntries(
          [...new FormData(form)].map(([k, v]) => [k.replace(/^document-/, ""), String(v)]),
        );
        try {
          const value = await submit(fields);
          if (epoch !== this.epoch) return;
          result = value;
          this.close();
        } catch (reason) {
          if (epoch !== this.epoch) return;
          error.textContent = errorText(
            reason instanceof DocumentApiError ? reason.payload : null,
            this.t,
            "documents.unavailable",
          );
          error.hidden = false;
        } finally {
          button.disabled = !!options.canSubmit && !options.canSubmit();
        }
      };
      this.modal.show({ returnFocus: previous });
    });
  }
  get generation() {
    return this.epoch;
  }
}
