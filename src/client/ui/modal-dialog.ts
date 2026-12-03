type FocusReturn = Element | (() => Element | null) | null;

/** Native showModal provides the focus trap and top layer. Features own their content and dismissal policy. */
export class ModalDialog {
  readonly element: HTMLDialogElement;
  private opener: FocusReturn = null;

  constructor(dialog: string | HTMLDialogElement, options: { id?: string; host?: ParentNode } = {}) {
    if (typeof dialog !== "string") {
      this.element = dialog;
      return;
    }
    this.element = document.createElement("dialog");
    this.element.className = dialog;
    if (options.id) this.element.id = options.id;
    (options.host ?? document.body).append(this.element);
  }

  show({
    returnFocus = document.activeElement,
    initialFocus,
    modal = true,
  }: { returnFocus?: FocusReturn; initialFocus?: HTMLElement; modal?: boolean } = {}) {
    this.opener = returnFocus;
    if (!this.element.open) {
      if (modal) this.element.showModal();
      else this.element.show();
    }
    initialFocus?.focus();
  }

  close() {
    if (this.element.open) this.element.close();
  }

  restoreFocus({
    fallback,
    preventScroll = true,
  }: { fallback?: () => HTMLElement | null; preventScroll?: boolean } = {}) {
    const opener = this.opener;
    this.opener = null;
    const target = typeof opener === "function" ? opener() : opener;
    if ((target instanceof HTMLElement || target instanceof SVGElement) && target.isConnected)
      target.focus({ preventScroll });
    else fallback?.()?.focus({ preventScroll });
  }

  interceptCancel(dismiss: () => void) {
    this.element.addEventListener("cancel", (event) => {
      event.preventDefault();
      dismiss();
    });
  }

  dismissBackdrop(dismiss: () => void, { bubble = false } = {}) {
    this.element.addEventListener("click", (event) => {
      if (!bubble) event.stopPropagation();
      if (event.target !== this.element) return;
      const { left, right, top, bottom } = this.element.getBoundingClientRect();
      if (event.clientX < left || event.clientX > right || event.clientY < top || event.clientY > bottom) dismiss();
    });
  }
}
