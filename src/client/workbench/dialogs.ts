import { errorMessage } from "../../shared/errors.js";
import { escapeHtml } from "../../shared/html.js";
import type { MessageId } from "../../shared/i18n/messages.js";
import type { PreparationSnapshot, WorkspacePreparation } from "../contracts/platform.js";
import { findElement, requireElement } from "../core/dom.js";
import { messageHtml, setMessageHtml } from "../i18n/index.js";
import { ModalDialog } from "../ui/modal-dialog.js";
import { createWorkbenchSearch, type WorkbenchSearchSources } from "./search.js";

const preparationStatuses = {
  waiting: "common.waiting",
  loading: "common.loading",
  ready: "common.ready2",
  error: "common.error",
} satisfies Record<PreparationSnapshot["steps"][number]["status"], MessageId>;

function fallbackFocus() {
  const navigation = findElement("#workspaceNavigationToggle");
  return navigation?.getClientRects().length ? navigation : findElement("#newTask");
}

export function createWorkbenchDialogs({
  preparation,
  ...sources
}: WorkbenchSearchSources & { preparation: Pick<WorkspacePreparation, "subscribe" | "retry"> }) {
  const { t } = sources;
  const modal = new ModalDialog("workbench-dialog", { id: "workbenchDialog" });
  const dialog = modal.element;
  let opener: Element | null | undefined;
  const button = (label: MessageId, action: string) =>
    `<button type="button" class="wb-button" data-wb="${action}">${messageHtml(label, undefined, t)}</button>`;

  function show(title: MessageId, body: string, searchLayout = false) {
    const active = document.activeElement;
    if (!dialog.open && !dialog.contains(active) && (active !== document.body || opener === undefined)) opener = active;
    search.close();
    dialog.classList.toggle("workbench-search-dialog", searchLayout);
    setMessageHtml(
      dialog,
      `<header><h2>${messageHtml(title, undefined, t)}</h2>${button("common.close", "close")}</header>${body}`,
    );
    modal.show({
      returnFocus: () =>
        opener instanceof HTMLElement &&
        opener !== document.body &&
        opener.getClientRects().length &&
        getComputedStyle(opener).visibility === "visible"
          ? opener
          : null,
      initialFocus: searchLayout ? undefined : requireElement('button[data-wb="close"]', dialog),
    });
  }

  const search = createWorkbenchSearch({
    ...sources,
    dialog,
    show: (title, body) => show(title, body, true),
  });

  function close() {
    search.close();
    modal.close();
  }

  dialog.addEventListener("cancel", () => search.close());
  dialog.addEventListener("close", () => {
    // close is dispatched later. It must not restore focus into an already replaced dialog.
    if (dialog.open || opener === undefined) return;
    search.close();
    modal.restoreFocus({ preventScroll: false, fallback: fallbackFocus });
    opener = undefined;
  });

  const progress = document.createElement("button");
  progress.type = "button";
  progress.className = "workbench-preparation";
  progress.id = "workbenchPreparation";
  progress.hidden = true;
  requireElement(".sidebar-footer").prepend(progress);

  let snapshot: PreparationSnapshot | undefined;
  preparation.subscribe((value) => {
    snapshot = value;
    const ready = value.steps.filter((step) => step.status === "ready").length;
    progress.hidden = ready === value.steps.length;
    setMessageHtml(
      progress,
      `<span>${messageHtml("workbench.workspacePreparation", undefined, t)} · ${ready}/${value.steps.length}</span><progress max="${value.steps.length}" value="${ready}"></progress>`,
    );
  });

  progress.onclick = () => {
    if (!snapshot) return;
    show(
      "workbench.workspacePreparation",
      `<ol class="wb-preparation-list">${snapshot.steps
        .map(
          (step) =>
            `<li>${messageHtml(step.label, undefined, t)}<strong>${messageHtml(preparationStatuses[step.status], undefined, t)}</strong></li>`,
        )
        .join("")}</ol>${button("common.retryWorkspaceReads", "retry")}`,
    );
    requireElement('button[data-wb="retry"]', dialog).onclick = () => {
      close();
      void preparation.retry();
    };
  };

  return {
    get open() {
      return dialog.open;
    },
    close,
    openSearch: search.open,
    showActionError(error: unknown) {
      const detail = errorMessage(error, "");
      show(
        "errors.couldNotCompleteAction",
        detail
          ? `<p role="alert" data-i18n-ignore>${escapeHtml(detail)}</p>`
          : `<p role="alert">${messageHtml("errors.unexpectedError", undefined, t)}</p>`,
      );
    },
  };
}
