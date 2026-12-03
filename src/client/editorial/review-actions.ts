import type { DocumentRecord } from "../../shared/documents/contracts.js";
import type { EditorialDetail, EditorialReceipt, EditorialSummary } from "../../shared/editorial/contracts.js";
import { editorialSummary } from "../../shared/editorial/summary.js";
import type { Translate } from "../../shared/i18n/messages.js";
import { errorText } from "../i18n/index.js";
import { EditorialApiError, type EditorialApi } from "./api.js";
import type { createEditorialTaskPanel } from "./task-panel.js";

export interface ReviewSession {
  api: EditorialApi;
  record: DocumentRecord;
  detail: EditorialDetail | null;
  history: EditorialSummary[];
  historyCursor: string | null;
  historyReads: number;
  busy: boolean;
  applying: boolean;
  prepareId: string | null;
  pendingSelection: string[] | null;
  resolve(receipt: EditorialReceipt | null): void;
  model: ReturnType<typeof createEditorialTaskPanel>;
}

interface ReviewActionsView {
  isCurrent(session: ReviewSession): boolean;
  controls(session: ReviewSession): void;
  show(session: ReviewSession, detail: EditorialDetail): void;
  renderHistory(session: ReviewSession): void;
  status(text: string, error?: boolean): void;
  historyId(): string;
  selectedEdits(): string[];
  closeAccepted(receipt: EditorialReceipt): void;
}

function requestRejected(error: unknown) {
  return error instanceof EditorialApiError && error.status >= 400 && error.status < 500;
}

/** Coordinates proposal requests using the state retained by each dialog opening. */
export function createEditorialReviewActions(t: Translate, view: ReviewActionsView) {
  async function loadHistory(session: ReviewSession) {
    const read = ++session.historyReads;
    const page = await session.api.history(session.record.id);
    if (!view.isCurrent(session) || read !== session.historyReads) return;
    const detail = session.detail;
    session.history = detail
      ? [
          { ...editorialSummary(detail.proposal), applied: !!detail.receipt, stale: detail.stale },
          ...page.reviews.filter((item) => item.id !== detail.proposal.id),
        ]
      : page.reviews;
    session.historyCursor = page.nextCursor;
    view.renderHistory(session);
    view.controls(session);
  }

  async function prepare(session: ReviewSession) {
    session.prepareId ??= crypto.randomUUID();
    const detail = await session.api.prepare(session.prepareId, session.record.id, session.record.revisionId);
    if (!view.isCurrent(session)) return;
    session.prepareId = null;
    view.show(session, detail);
    await loadHistory(session);
  }

  async function moreHistory(session: ReviewSession) {
    if (!session.historyCursor) return;
    const page = await session.api.history(session.record.id, session.historyCursor);
    if (!view.isCurrent(session)) return;
    const known = new Set(session.history.map((review) => review.id));
    session.history.push(...page.reviews.filter((review) => !known.has(review.id)));
    session.historyCursor = page.nextCursor;
    view.renderHistory(session);
  }

  async function readDetail(session: ReviewSession, id: string | null | undefined) {
    if (!id) return;
    const detail = await session.api.detail(id);
    if (view.isCurrent(session)) view.show(session, detail);
  }

  async function apply(session: ReviewSession) {
    if (!session.detail) return;
    session.pendingSelection ??= view.selectedEdits();
    if (!session.pendingSelection.length) return;
    session.applying = true;
    const { receipt } = await session.api.accept(
      session.detail.proposal.id,
      session.detail.digest,
      session.pendingSelection,
    );
    session.pendingSelection = null;
    session.resolve(receipt);
    if (view.isCurrent(session)) view.closeAccepted(receipt);
  }

  async function recoverSelection(session: ReviewSession) {
    if (!session.pendingSelection || !session.detail) return;
    try {
      const detail = await session.api.detail(session.detail.proposal.id);
      if (view.isCurrent(session)) {
        session.pendingSelection = detail.pending?.selected ?? null;
        view.show(session, detail);
      }
    } catch {
      /* Retain the confirmed selection until its durable state can be read. */
    }
  }

  function dispatch(session: ReviewSession, action: string) {
    switch (action) {
      case "prepare":
        return prepare(session);
      case "more-history":
        return moreHistory(session);
      case "history":
        return readDetail(session, view.historyId());
      case "apply":
        return apply(session);
      case "model-view":
        return readDetail(session, session.model.proposalId());
      default:
        return session.model.run(action);
    }
  }

  async function run(session: ReviewSession, action: string) {
    if (session.busy) return;
    session.busy = true;
    view.controls(session);
    view.status(t(action === "more-history" ? "editorial.loadingHistory" : "editorial.working"));
    try {
      await dispatch(session, action);
      if (view.isCurrent(session)) view.status("");
    } catch (error) {
      const rejected = requestRejected(error);
      if (rejected) await recoverSelection(session);
      if (view.isCurrent(session)) {
        const message =
          session.pendingSelection && !rejected
            ? t("editorial.uncertainApply")
            : errorText(error instanceof EditorialApiError ? error.payload : null, t, "editorial.unavailable");
        view.status(message, true);
      } else session.resolve(null);
    } finally {
      session.busy = false;
      session.applying = false;
      view.controls(session);
    }
  }

  return { loadHistory, run };
}
