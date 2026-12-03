import type { DocumentRecord, DocumentSpace } from "../../../shared/documents/contracts.js";
import type { DocumentPlacement } from "../../../shared/documents/placements.js";
import type { Translate } from "../../../shared/i18n/messages.js";
import { setMessageHtml } from "../../i18n/index.js";
import { ModalDialog } from "../../ui/modal-dialog.js";
import { publicationFrame, publicationLinks } from "./views.js";

interface PublicationCatalogView {
  placements: DocumentPlacement[];
  spaces: DocumentSpace[];
}

const targetActions = new Set(["build", "delivery", "edit", "remove", "theme", "source-profile"]);
const recoveryActions = new Set(["history", "refresh", "retry"]);
const loadingActions = new Set(["refresh", "retry"]);

export function requiresPublicationDestination(action: string) {
  return targetActions.has(action);
}

export class DocumentPublicationView {
  private readonly dialog = new ModalDialog("document-publication-dialog", { id: "documentPublicationDialog" });

  constructor(
    private readonly t: Translate,
    close: () => void,
    run: (trigger: HTMLButtonElement) => void,
  ) {
    this.dialog.element.setAttribute("aria-labelledby", "documentPublicationTitle");
    this.dialog.interceptCancel(close);
    this.dialog.element.addEventListener("click", (event) => {
      const trigger =
        event.target instanceof Element ? event.target.closest<HTMLButtonElement>("[data-placement-action]") : null;
      if (!trigger || trigger.disabled) return;
      if (trigger.dataset.placementAction === "close") close();
      else run(trigger);
    });
  }

  open(source: DocumentRecord, channels: boolean, editorial: boolean) {
    setMessageHtml(this.dialog.element, publicationFrame(this.t, source));
    this.get('[data-placement-action="channels"]').hidden = !channels;
    this.get('[data-placement-action="spacing"]').hidden = !editorial;
    this.get(".document-publication-channels").hidden = !channels && !editorial;
    this.dialog.show();
  }

  close() {
    this.dialog.close();
    this.dialog.restoreFocus();
  }

  notice(text: string, error = false) {
    const node = this.get("#placementNotice");
    node.textContent = text;
    node.hidden = !text;
    node.dataset.error = String(error);
  }

  controls(catalog: PublicationCatalogView | undefined, busy: boolean, pending: boolean) {
    this.get("#placementRecoveryNotice").hidden = !pending;
    const spaces = new Set(catalog?.spaces.map(({ id }) => id));
    const available = new Set(catalog?.placements.filter(({ spaceId }) => spaces.has(spaceId)).map(({ id }) => id));
    for (const button of this.dialog.element.querySelectorAll<HTMLButtonElement>("[data-placement-action]")) {
      const action = button.dataset.placementAction!;
      button.disabled =
        action !== "close" &&
        (busy ||
          (!catalog && !loadingActions.has(action)) ||
          (pending && !recoveryActions.has(action)) ||
          (action === "add" && !spaces.size) ||
          (requiresPublicationDestination(action) && !available.has(button.dataset.id ?? "")));
    }
  }

  render({ placements, spaces }: PublicationCatalogView, destinations: boolean) {
    const body = this.get(".document-publication-body");
    const top = body.scrollTop;
    setMessageHtml(this.get("#documentPlacementList"), publicationLinks(this.t, placements, spaces, destinations));
    body.scrollTop = top;
  }

  focusAction(name: string, id?: string) {
    const selector = `[data-placement-action="${CSS.escape(name)}"]` + (id ? `[data-id="${CSS.escape(id)}"]` : "");
    const target =
      this.dialog.element.querySelector<HTMLButtonElement>(selector + ":enabled") ??
      this.dialog.element.querySelector<HTMLButtonElement>('[data-placement-action="add"]:enabled') ??
      this.get<HTMLButtonElement>('[data-placement-action="refresh"]');
    target.focus({ preventScroll: true });
  }

  private get<T extends HTMLElement = HTMLElement>(selector: string) {
    return this.dialog.element.querySelector<T>(selector)!;
  }
}
