import { ModalDialog } from "../ui/modal-dialog.js";
import type { Translate } from "../../shared/i18n/messages.js";
import type { DocumentRecord } from "../../shared/documents/contracts.js";
import type { EditorialDetail, EditorialReceipt } from "../../shared/editorial/contracts.js";
import { editorialSummary } from "../../shared/editorial/summary.js";
import { setMessageHtml, localizeText, errorText } from "../i18n/index.js";

import { editorialApiFor, EditorialApiError } from "./api.js";
import { editorialFrame, suggestionView, editorialHistory } from "./views.js";
import { createEditorialTaskPanel } from "./task-panel.js";

import { createEditorialReviewActions, type ReviewSession } from "./review-actions.js";

/** Each opening owns its requests and result. A hidden in-flight commit still returns its authorized receipt. */
export function createEditorialWorkspace(t: Translate) {
  const modal = new ModalDialog("publishing-dialog editorial-dialog", { id: "editorialDialog" });
  const dialog = modal.element;
  dialog.setAttribute("aria-labelledby", "editorialTitle");
  let session: ReviewSession | null = null;
  const get = <T extends Element>(selector: string) => dialog.querySelector<T>(selector)!;
  function close(force = false, receipt: EditorialReceipt | null = null) {
    const current = session;
    session = null;
    modal.close();
    if (!current) return;
    current.model.close();
    if (force || !current.applying || receipt) current.resolve(receipt);
    modal.restoreFocus();
  }
  function status(value: string, error = false) {
    const target = get<HTMLElement>("#editorialStatus");
    target.textContent = value;
    target.dataset.error = String(error);
  }
  function reportUnavailable(current: ReviewSession, error: unknown) {
    if (session === current)
      status(errorText(error instanceof EditorialApiError ? error.payload : null, t, "editorial.unavailable"), true);
  }
  function controls(current: ReviewSession) {
    if (session !== current) return;
    for (const input of dialog.querySelectorAll<HTMLInputElement | HTMLButtonElement | HTMLSelectElement>(
      "input,button,select",
    )) {
      if (input.dataset.editorialAction === "close") continue;
      input.disabled =
        current.busy ||
        (!!current.pendingSelection && input.dataset.editorialAction !== "apply") ||
        (!!current.detail?.receipt && input.matches("input")) ||
        (!!current.detail?.stale && input.matches("input"));
    }
    const selected = dialog.querySelectorAll("[data-editorial-edit]:checked").length;
    get<HTMLButtonElement>('[data-editorial-action="apply"]').disabled =
      current.busy ||
      !current.detail ||
      current.detail.stale ||
      !!current.detail.receipt ||
      (!selected && !current.pendingSelection);
    localizeText(
      get('[data-editorial-action="apply"]'),
      current.pendingSelection && !current.busy ? "editorial.retryApply" : "editorial.apply",
      undefined,
      t,
    );
    current.model.updateControls();
    get<HTMLButtonElement>('[data-editorial-action="more-history"]').hidden = !current.historyCursor;
    localizeText(
      get("#editorialSelected"),
      "editorial.selectedCount",
      { count: current.pendingSelection?.length ?? selected },
      t,
    );
  }
  function renderHistory(current: ReviewSession) {
    setMessageHtml(get("#editorialHistory"), editorialHistory(t, current.history, current.detail?.proposal.id || ""));
  }
  function show(current: ReviewSession, detail: EditorialDetail) {
    current.detail = detail;
    current.pendingSelection = detail.receipt ? null : (detail.pending?.selected ?? current.pendingSelection);
    current.history = [
      { ...editorialSummary(detail.proposal), applied: !!detail.receipt, stale: detail.stale },
      ...current.history.filter((item) => item.id !== detail.proposal.id),
    ];
    setMessageHtml(get("#editorialSuggestions"), suggestionView(t, detail));
    renderHistory(current);
    controls(current);
    if (detail.proposal.producer.kind === "model" && matchMedia("(max-width: 700px)").matches) {
      get<HTMLDetailsElement>(".editorial-model-controls").open = false;
      requestAnimationFrame(() => {
        if (session !== current || current.detail !== detail) return;
        const layout = get<HTMLElement>(".publishing-layout"),
          main = get<HTMLElement>(".publishing-main");
        layout.scrollTo({
          top: main.getBoundingClientRect().top - layout.getBoundingClientRect().top + layout.scrollTop,
          behavior: "instant",
        });
      });
    }
  }
  const actions = createEditorialReviewActions(t, {
    isCurrent: (current) => session === current,
    controls,
    status,
    show,
    renderHistory,
    historyId: () => get<HTMLSelectElement>("#editorialHistory").value,
    selectedEdits: () =>
      [...dialog.querySelectorAll<HTMLInputElement>("[data-editorial-edit]:checked")].map(
        (input) => input.dataset.editorialEdit!,
      ),
    closeAccepted: (receipt) => close(false, receipt),
  });
  const run = (action: string) => {
    if (session) void actions.run(session, action);
  };
  modal.interceptCancel(() => close());
  dialog.addEventListener("click", (event) => {
    const button =
      event.target instanceof Element ? event.target.closest<HTMLButtonElement>("[data-editorial-action]") : null;
    if (!button || button.disabled) return;
    if (button.dataset.editorialAction === "close") close();
    else run(button.dataset.editorialAction!);
  });
  dialog.addEventListener("change", (event) => {
    if ((event.target as Element).id === "editorialHistory") run("history");
    else if ((event.target as Element).id === "editorialTaskHistory" && session)
      session.model.select((event.target as HTMLSelectElement).value);
    else if (session) controls(session);
  });
  return {
    close: () => close(true),
    open(record: DocumentRecord, options?: { projectId?: string }): Promise<EditorialReceipt | null> {
      close(true);
      return new Promise((resolve) => {
        const api = editorialApiFor(options?.projectId);
        const previous = document.activeElement;
        const current: ReviewSession = {
          api,
          record,
          detail: null,
          history: [],
          historyCursor: null,
          historyReads: 0,
          busy: false,
          applying: false,
          prepareId: null,
          pendingSelection: null,
          resolve,
          model: createEditorialTaskPanel({
            dialog,
            record,
            api,
            t,
            isCurrent: () => session === current,
            blockedByReview: () => current.busy || !!current.pendingSelection,
            changed: () => controls(current),
            failed: (error) => reportUnavailable(current, error),
          }),
        };
        session = current;
        setMessageHtml(dialog, editorialFrame(t, record.title));
        current.model.mount();
        modal.show({ returnFocus: previous instanceof HTMLElement ? previous : null });
        void actions.loadHistory(current).catch((error) => reportUnavailable(current, error));
        run("prepare");
        void current.model.load().catch((error) => reportUnavailable(current, error));
      });
    },
  };
}
