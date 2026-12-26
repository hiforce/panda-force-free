import { needsSessions } from "../core/route-demand.js";
import { onVisible, onRelease, attach } from "../core/view-life.js";
import { errorMessage, isTransportSwitch } from "../../shared/errors.js";
import type { ApprovalModel } from "../../shared/data-contracts.js";
import type { DataView } from "../../shared/data-view.js";
import type { EngineEnvelope, EngineEventParameters } from "../../shared/engine/contracts.js";
import type { ApprovalRequest, RequestId, SessionSummary } from "../../shared/engine/types.js";
import { engineQuestions, type EngineQuestion } from "../../shared/engine/questions.js";
import { isRecord } from "../../shared/records.js";
import type { Translate } from "../../shared/i18n/messages.js";
import type {
  ActivityPort,
  ApprovalsPort,
  EnvironmentPort,
  NoticesPort,
  PanelsPort,
  ReviewPort,
  TransportPort,
} from "../contracts/features.js";
import type { StateReader, StateWriter } from "../contracts/ownership.js";
import { findElement, findElements, requireElement } from "../core/dom.js";
import { createApprovalRecovery } from "./approval-recovery.js";
import { localizeText, messageHtml, setMessageHtml } from "../i18n/index.js";
import {
  approvalDecisionResponse,
  buildApprovalModel,
  normalizeApprovalRequest,
  permissionRows,
} from "../../shared/engine/codex-approval.js";
import { codexIcon } from "../core/codex-icons.js";
import { createUserInputCard } from "../ui/user-input.js";
import { ModalDialog } from "../ui/modal-dialog.js";

type PendingRequest = Pick<EngineEnvelope, "params" | "surface"> &
  Pick<ApprovalRequest, "id" | "method" | "originalMethod">;
type ApprovalPresentation = Pick<EnvironmentPort, "$" | "t" | "i18n" | "escapeHtml" | "shortPath">;
type RequestPlacement = { container?: HTMLElement | null };
type Respond = TransportPort["respondToEngine"];
type ReportError = NoticesPort["addPersistentError"];
type Submission = { pending: boolean; failed: boolean };
type UserInputDraft = Record<string, { selected: string; text: string } | undefined>;

interface ApprovalOptions {
  onPendingChange?: () => void;
  presentation: ApprovalPresentation;
  state: StateReader<"approvals">;
  mutations: StateWriter<"approvals">;
  approvalMenuController: ApprovalsPort["approvalMenuController"];
  respondToEngine: Respond;
  addPersistentError: ReportError;
  timeline: Pick<ActivityPort, "ensureActivity" | "setApprovalWaiting"> & {
    belongsToActiveThread(params: { threadId?: unknown }): boolean;
    ensureTurnTimeline(turnId: string): HTMLElement;
    scrollBottom(): void;
  };
  review: {
    diffForTurn: ReviewPort["diffForTurn"];
    openReviewPanel: PanelsPort["openReviewPanel"];
  };
}

const USER_INPUT_METHODS = ["item/tool/requestUserInput", "tool/requestUserInput"];

function prependSessionContext(
  card: HTMLElement,
  threadId: string | undefined,
  threads: readonly DataView<SessionSummary>[],
  t: Translate,
) {
  const name = threads.find((thread) => thread.id === threadId)?.name || threadId || t("approvals.currentWorkspace");
  const session = document.createElement("p");
  session.className = "approval-session-context";
  localizeText(session, "approvals.sessionContext", { name }, t);
  card.prepend(session);
}

function approvalIcon(kind: string) {
  return kind === "network"
    ? codexIcon("globe")
    : kind === "patch"
      ? codexIcon("fileDiff")
      : kind === "permission"
        ? codexIcon("shield")
        : codexIcon("terminal");
}
type CardPresentation = Pick<ApprovalPresentation, "t" | "escapeHtml" | "shortPath"> &
  Pick<ApprovalOptions["review"], "diffForTurn">;
function approvalBody(
  model: ApprovalModel,
  p: EngineEventParameters,
  { t, escapeHtml, shortPath, diffForTurn }: CardPresentation,
) {
  if (model.kind === "exec" || model.kind === "network")
    return `<div class="approval-command"><code>${escapeHtml(p.command || model.title)}</code></div>`;
  if (model.kind === "patch") {
    const review = p.turnId ? diffForTurn(p.turnId) : null;
    return review?.hasChanges
      ? `<button type="button" class="approval-review-link">${codexIcon("fileDiff")}${messageHtml("approvals.reviewChangedFiles", { count: review.fileCount }, t)}<span class="plus">+${review.linesAdded}</span><span class="minus">−${review.linesDeleted}</span></button>`
      : "";
  }
  return permissionRows(p.permissions)
    .map(
      (row) =>
        `<div class="permission-row"><span>${messageHtml(row.labelKey, undefined, t)}</span><code>${row.valueKey ? messageHtml(row.valueKey, undefined, t) : escapeHtml(shortPath(row.value))}</code></div>`,
    )
    .join("");
}
function createApprovalCard(model: ApprovalModel, p: EngineEventParameters, presentation: CardPresentation) {
  const { t, escapeHtml, shortPath } = presentation;
  const card = document.createElement("section");
  card.className = "approval-card";
  card.dataset.codexApprovalSurface = "";
  setMessageHtml(
    card,
    `<div class="approval-content"><div class="approval-identity">${approvalIcon(model.kind)}<span>${messageHtml(model.identityKey, model.identityValues, t)}</span></div><div class="approval-title">${model.titleKey ? messageHtml(model.titleKey, model.titleValues, t) : escapeHtml(model.title)}</div>${model.subtitle ? `<div class="approval-subtitle">${model.subtitleKey ? messageHtml(model.subtitleKey, model.subtitleValues, t) : escapeHtml(shortPath(model.subtitle))}</div>` : ""}${model.reason ? `<div class="approval-reason"><span>${messageHtml("approvals.reason", undefined, t)}</span><p>${escapeHtml(model.reason)}</p></div>` : ""}</div><div class="approval-body">${approvalBody(model, p, presentation)}</div><form class="approval-actions">${model.leading ? `<button type="button" class="approval-leading">${messageHtml(model.leading.labelKey, model.leading.labelValues, t)}</button>` : ""}<div class="approval-actions-main"><button type="submit" class="approval-primary">${messageHtml(model.primary.labelKey, model.primary.labelValues, t)}</button>${model.scoped ? `<button type="button" class="approval-scoped">${messageHtml(model.scoped.labelKey, model.scoped.labelValues, t)}</button>` : ""}<button type="button" class="approval-deny danger">${messageHtml(model.deny.labelKey, model.deny.labelValues, t)}</button></div></form>`,
  );
  return card;
}

function rejectRequest(
  id: RequestId,
  respondToEngine: Respond,
  addPersistentError: ReportError,
  error: { code: number; message: string },
) {
  void respondToEngine(id, null, error).catch((error) => {
    if (!isTransportSwitch(error)) addPersistentError(errorMessage(error));
  });
}

function createApprovalInbox(t: Translate) {
  const notice = document.createElement("button");
  notice.id = "pendingApprovalNotice";
  notice.type = "button";
  notice.className = "pending-approval-notice";
  notice.hidden = true;
  notice.setAttribute("aria-live", "polite");
  attach(notice);
  const modal = new ModalDialog("workbench-dialog approval-inbox", { id: "approvalInboxDialog" });
  const inbox = modal.element;
  setMessageHtml(
    inbox,
    `<header><h2>${messageHtml("approvals.requestsRequiringYourAttention", undefined, t)}</h2><button type="button" class="wb-button">${messageHtml("common.close", undefined, t)}</button></header><div class="approval-inbox-list"></div>`,
  );
  requireElement("header button", inbox).onclick = () => modal.close();
  return { notice, inbox, modal, list: requireElement(".approval-inbox-list", inbox) };
}

function bindApprovalInbox(
  { notice, inbox, modal, list }: ReturnType<typeof createApprovalInbox>,
  { i18n, t }: ApprovalPresentation,
  pending: ReadonlyMap<RequestId, PendingRequest>,
  callbacks: {
    onPendingChange(): void;
    receive(request: PendingRequest, options: RequestPlacement): Promise<void>;
    dismiss(): void;
  },
) {
  function pendingChanged() {
    notice.hidden = pending.size === 0;
    localizeText(notice, "approvals.reviewRequestsCount", { count: pending.size }, t);
    callbacks.onPendingChange();
    if (!pending.size) modal.close();
  }
  onRelease(
    i18n?.subscribe(() => {
      pendingChanged();
      localizeText(findElement("header h2", inbox), "approvals.requestsRequiringYourAttention", undefined, t);
      localizeText(findElement("header button", inbox), "common.close", undefined, t);
    }),
  );
  notice.onclick = () => {
    modal.show({ returnFocus: notice });
    for (const request of pending.values()) void callbacks.receive(request, { container: list });
  };
  inbox.addEventListener("close", () => {
    if (inbox.open) return;
    callbacks.dismiss();
    if (!notice.hidden) modal.restoreFocus();
  });
  return pendingChanged;
}

function isQuestionRequest(request: PendingRequest) {
  return request.surface?.kind === "questions" || USER_INPUT_METHODS.includes(request.method);
}

function isApprovalRequest(request: PendingRequest) {
  return (
    request.surface?.kind === "approval" ||
    [
      "item/commandExecution/requestApproval",
      "item/fileChange/requestApproval",
      "item/permissions/requestApproval",
    ].includes(request.method)
  );
}

function readRequestQuestions(request: PendingRequest): EngineQuestion[] | null {
  const value = request.surface?.kind === "questions" ? request.surface.questions : request.params?.questions;
  if (value == null || (Array.isArray(value) && !value.length)) return [];
  if (!Array.isArray(value) || value.length > 100) return null;
  try {
    // Older engines send null for the absent choice list on free-text questions.
    return engineQuestions(
      value.map((question) =>
        isRecord(question) && question.options === null ? { ...question, options: undefined } : question,
      ),
    );
  } catch {
    return null;
  }
}

function updateSubmissionCard(card: HTMLElement, submission: Submission | undefined, t: Translate) {
  card.dataset.submitting = String(Boolean(submission?.pending));
  findElements("button", card).forEach((button) => (button.disabled = Boolean(submission?.pending)));
  let message = findElement(".approval-submit-error", card);
  if (!submission?.failed) {
    message?.remove();
    return;
  }
  if (!message) {
    message = document.createElement("p");
    message.className = "approval-submit-error";
    message.setAttribute("role", "alert");
    card.append(message);
  }
  localizeText(message, "errors.couldNotSubmitTheDecisionTheRequestIsStillWaiting", undefined, t);
}

function bindApprovalActions(
  card: HTMLElement,
  model: ApprovalModel,
  answer: (decision: unknown) => Promise<void>,
  openReview: () => void,
) {
  requireElement("form", card).onsubmit = (event) => {
    event.preventDefault();
    void answer(model.primary.decision);
  };
  requireElement(".approval-deny", card).onclick = () => answer(model.deny.decision);
  findElement(".approval-scoped", card)?.addEventListener("click", () => model.scoped && answer(model.scoped.decision));
  findElement(".approval-leading", card)?.addEventListener(
    "click",
    () => model.leading && answer(model.leading.decision),
  );
  findElement(".approval-review-link", card)?.addEventListener("click", openReview);
}

/** Approval receipts and drafts belong to the request and survive timeline card replacement. */
export function createApprovals({
  onPendingChange = () => {},
  presentation,
  state,
  approvalMenuController,
  respondToEngine,
  addPersistentError,
  timeline,
  review,
  mutations,
}: ApprovalOptions): Omit<ApprovalsPort, "approvalMenuController"> {
  const { $, t, escapeHtml, shortPath } = presentation;
  const { belongsToActiveThread, ensureTurnTimeline, ensureActivity, setApprovalWaiting, scrollBottom } = timeline;
  const { diffForTurn, openReviewPanel } = review;
  const pendingApprovals = new Map<RequestId, PendingRequest>();
  const recovery = createApprovalRecovery({
    pending: pendingApprovals,
    receive: applyServerRequest,
    remove: resolveServerRequest,
  });
  const userInputDrafts = new Map<RequestId, UserInputDraft>();
  // Submission state belongs to the request, because history can replace its card.
  const approvalSubmissions = new Map<RequestId, Submission>();
  const inboxView = createApprovalInbox(t);
  const { inbox, list } = inboxView;
  const pendingChanged = bindApprovalInbox(inboxView, presentation, pendingApprovals, {
    onPendingChange,
    receive: applyServerRequest,
    dismiss() {
      for (const [id, card] of state.requestCards)
        if (inbox.contains(card)) {
          card.remove();
          mutations.collection("requestCards").delete(id);
        }
      restorePendingApprovals();
    },
  });
  watchApprovals(
    () => pendingApprovals.size,
    () => void recovery.refresh(),
  );
  function resolveServerRequest(requestId: RequestId) {
    recovery.observe(requestId);
    const req = pendingApprovals.get(requestId),
      card = state.requestCards.get(requestId);
    if (card?.previousElementSibling instanceof HTMLElement && (!req || !isQuestionRequest(req))) {
      const itemId = req?.params?.itemId;
      setApprovalWaiting(card.previousElementSibling, String(itemId || ""), false);
    }
    pendingApprovals.delete(requestId);
    approvalSubmissions.delete(requestId);
    pendingChanged();
    userInputDrafts.delete(requestId);
    approvalMenuController.closeFor(card ?? null);
    card?.remove();
    mutations.collection("requestCards").delete(requestId);
  }
  function restorePendingApprovals() {
    for (const req of pendingApprovals.values())
      if (inbox.open || belongsToActiveThread(req.params || {})) void applyServerRequest(req);
  }
  function syncApprovalSubmission(requestId: RequestId) {
    const card = state.requestCards.get(requestId);
    if (card) updateSubmissionCard(card, approvalSubmissions.get(requestId), t);
  }

  function showQuestions(
    req: PendingRequest,
    questions: readonly EngineQuestion[],
    container: HTMLElement | null,
    existing: HTMLElement | undefined,
  ) {
    const p = req.params || {};
    approvalMenuController.closeFor(existing ?? null);
    existing?.remove();
    const draft = userInputDrafts.get(req.id) || {};
    userInputDrafts.set(req.id, draft);
    const card = createUserInputCard(
      { id: req.id, params: { questions } },
      {
        t,
        respond: respondToEngine,
        onResolved: resolveServerRequest,
        onError: (message) => addPersistentError(message),
        draft,
      },
    );
    if (container) {
      prependSessionContext(card, p.threadId, state.threads, t);
    }
    (container || requireElement(".turn-event-stream", ensureTurnTimeline(p.turnId || "questions"))).append(card);
    mutations.collection("requestCards").set(req.id, card);
    scrollBottom();
  }

  function showApproval(req: PendingRequest, container: HTMLElement | null, existing: HTMLElement | undefined) {
    const p = req.params || {};
    const itemId = String(p.itemId || "");
    approvalMenuController.closeFor(existing ?? null);
    existing?.remove();
    const group = container ? null : ensureActivity(p.turnId || "approval", $("#conversation"), itemId),
      model = req.surface?.kind === "approval" ? req.surface.model : buildApprovalModel(req),
      card = createApprovalCard(model, p, { t, escapeHtml, shortPath, diffForTurn });
    if (container) {
      prependSessionContext(card, p.threadId, state.threads, t);
      container.append(card);
    } else group?.after(card);
    mutations.collection("requestCards").set(req.id, card);
    syncApprovalSubmission(req.id);
    if (group) setApprovalWaiting(group, itemId, true);
    const answer = async (decision: unknown) => {
      approvalMenuController.closeFor(card ?? null);
      if (approvalSubmissions.get(req.id)?.pending) return;
      const submission = { pending: true, failed: false };
      approvalSubmissions.set(req.id, submission);
      syncApprovalSubmission(req.id);
      try {
        await respondToEngine(req.id, req.surface ? decision : approvalDecisionResponse(req, decision, model.kind));
        if (approvalSubmissions.get(req.id) !== submission) return;
        if (group) setApprovalWaiting(group, itemId, decision !== model.deny.decision);
        resolveServerRequest(req.id);
      } catch (error) {
        if (pendingApprovals.has(req.id) && approvalSubmissions.get(req.id) === submission) {
          submission.pending = false;
          submission.failed = true;
          syncApprovalSubmission(req.id);
          if (!isTransportSwitch(error)) addPersistentError(errorMessage(error));
        }
      }
    };
    bindApprovalActions(card, model, answer, () => openReviewPanel(p.turnId ? diffForTurn(p.turnId) : null));
    scrollBottom();
  }

  function onServerRequest(req: PendingRequest, options?: RequestPlacement) {
    recovery.observe(req.id);
    return applyServerRequest(req, options);
  }

  async function applyServerRequest(
    incoming: PendingRequest,
    { container = inbox.open ? list : null }: RequestPlacement = {},
  ) {
    const req = normalizeApprovalRequest(incoming);
    const p = req.params || {};
    const existing = state.requestCards.get(req.id);
    const visible =
      existing?.isConnected && (container ? container.contains(existing) : $("#conversation").contains(existing));
    const canShow = container || belongsToActiveThread(p);
    const questions = isQuestionRequest(req);
    if (!questions && !isApprovalRequest(req)) {
      rejectRequest(req.id, respondToEngine, addPersistentError, { code: -32601, message: "Unsupported request" });
      return;
    }
    const questionList = questions ? readRequestQuestions(req) : null;
    if (questions && !questionList) {
      if (!pendingApprovals.has(req.id))
        rejectRequest(req.id, respondToEngine, addPersistentError, { code: -32602, message: "Invalid questionnaire" });
      return;
    }
    pendingApprovals.set(req.id, req);
    pendingChanged();
    if (!canShow || visible) return;
    if (questionList) showQuestions(req, questionList, container, existing);
    else showApproval(req, container, existing);
  }

  function clearApprovals({ removeCards = false } = {}) {
    recovery.cancel();
    approvalMenuController.close();
    pendingApprovals.clear();
    approvalSubmissions.clear();
    pendingChanged();
    userInputDrafts.clear();
    if (removeCards) for (const card of state.requestCards.values()) card.remove();
    mutations.collection("requestCards").clear();
  }
  function pendingForThread(id: string) {
    return [...pendingApprovals.values()].find(
      (req) => req.params?.threadId === id || (!req.params?.threadId && state.active?.id === id),
    );
  }
  return {
    pendingInteraction: (id) => {
      const request = pendingForThread(id);
      return request ? (isQuestionRequest(request) ? "question" : "approval") : null;
    },
    pendingCard: (id) => {
      const request = pendingForThread(id);
      return request ? state.requestCards.get(request.id) || null : null;
    },
    onServerRequest,
    resolveServerRequest,
    restorePendingApprovals,
    clearApprovals,
    hasPendingApproval: (id) => [...pendingApprovals.values()].some((req) => req.params?.threadId === id),
    refreshPendingApprovals: recovery.refresh,
  };
}

function watchApprovals(count: () => number, refresh: () => void) {
  onVisible(() => {
    if (needsSessions() || count()) refresh();
  }, 8000);
}
