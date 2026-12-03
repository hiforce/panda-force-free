import { botTaskAction, botTaskReview } from "../../shared/bots/actions.js";
import type { BotReview, BotReviewAnswer, BotTask } from "../../shared/bots/contracts.js";
import { localizeText, setMessageHtml } from "../i18n/index.js";
import { finishBotDialogAction, isBotDialogOpen, runBotDialogAction, setBotDialogNotice } from "./dialog.js";
import { botCallbackHtml, botTaskActionName } from "./task-detail-view.js";
import type { BotContext } from "./ui.js";

type ReviewState = { kind: "editing" } | { kind: "uncertain"; answer: BotReviewAnswer } | { kind: "stale" };

function reviewResult(result: { task?: BotTask } | null, id: string, answer: BotReviewAnswer) {
  const task = result?.task;
  if (!task || task.id !== id || typeof task.status !== "string") throw new Error("unavailable");
  const recorded = task.reviewHistory?.find((item) => item.id === answer.reviewId)?.answer;
  if (recorded && recorded.optionId === answer.optionId && recorded.message === answer.message) return "accepted";
  if (recorded || task.status !== "review" || botTaskReview(task).id !== answer.reviewId) return "stale";
  return "pending";
}

function syncReviewForm(form: HTMLFormElement, message: HTMLTextAreaElement, state: ReviewState, context: BotContext) {
  const locked = state.kind !== "editing";
  message.readOnly = locked;
  for (const choice of form.querySelectorAll<HTMLInputElement>('input[type="radio"]')) choice.disabled = locked;
  const clear = form.querySelector<HTMLButtonElement>("[data-bot-review-clear]");
  if (clear) clear.disabled = locked;
  localizeText(
    form.querySelector<HTMLButtonElement>("[data-bot-review-submit]")!,
    state.kind === "stale"
      ? "cli.botReviewOpenLatest"
      : state.kind === "uncertain"
        ? "cli.botReviewCheckStatus"
        : "cli.botReviewContinue",
    {},
    context.t,
  );
}

interface BotReviewDialog {
  task: BotTask;
  review: BotReview;
  id: string;
  signal: AbortSignal;
  reopen(): Promise<void>;
}

export function bindBotReview(dialog: HTMLDialogElement, context: BotContext, view: BotReviewDialog) {
  const form = dialog.querySelector<HTMLFormElement>("[data-bot-review]");
  if (!form) return;
  const { task, review, id, signal, reopen } = view;
  const message = form.elements.namedItem("pf-bot-review-message") as HTMLTextAreaElement;
  const selected = () => form.querySelector<HTMLInputElement>('input[name="pf-bot-review-option"]:checked');
  const currentOption = () => review.options.find((item) => item.id === selected()?.value);
  let state: ReviewState = { kind: "editing" };
  const path = "/tasks/" + id;

  function updateCallback() {
    setMessageHtml(
      dialog.querySelector<HTMLElement>("[data-bot-review-callback]")!,
      botCallbackHtml(task, message.value.trim() ? null : (currentOption()?.actionId ?? null), context.t),
    );
    message.setCustomValidity("");
  }

  async function check(answer: BotReviewAnswer) {
    if (!isBotDialogOpen(dialog) || signal.aborted) return "closed";
    try {
      return reviewResult(await context.api<{ task?: BotTask } | null>(path, "GET", undefined, signal), id, answer);
    } catch {
      return "unknown";
    }
  }

  async function settle(result: Awaited<ReturnType<typeof check>>, answer: BotReviewAnswer) {
    if (!isBotDialogOpen(dialog) || signal.aborted) return;
    switch (result) {
      case "accepted":
        await finishBotDialogAction(dialog, context, "cli.botReviewSubmitted");
        break;
      case "stale":
        state = { kind: "stale" };
        setBotDialogNotice(dialog, context.t("cli.botReviewStale"));
        break;
      case "unknown":
        state = { kind: "uncertain", answer };
        setBotDialogNotice(dialog, context.t("cli.botReviewUnknown"));
        break;
      case "pending":
        state = { kind: "editing" };
        break;
    }
  }

  async function submit(answer: BotReviewAnswer) {
    let failure: unknown;
    let confirmed = false;
    try {
      const result = await context.api<{ task?: BotTask } | null>(path + "/review", "POST", answer);
      confirmed = reviewResult(result, id, answer) === "accepted";
      if (!confirmed) failure = new Error("unavailable");
    } catch (error) {
      failure = error;
    }
    const result = confirmed ? "accepted" : await check(answer);
    await settle(result, answer);
    if (result === "pending") throw failure;
  }

  const run = (work: () => Promise<void>) =>
    runBotDialogAction(dialog, context, work, () => syncReviewForm(form, message, state, context));

  function answerFromForm(): BotReviewAnswer | undefined {
    const option = currentOption();
    const text = message.value.trim();
    if (!option && !text) {
      message.setCustomValidity(context.t("cli.botReviewAnswerRequired"));
      message.reportValidity();
      return;
    }
    if (!text && option?.actionId && botTaskAction(task, option.actionId)?.callback) {
      const action = botTaskActionName(task, option.actionId, context.t);
      if (!window.confirm(context.t("cli.botConfirmReviewAction", { action }))) return;
    }
    return { reviewId: review.id, ...(option ? { optionId: option.id } : {}), ...(text ? { message: text } : {}) };
  }

  form.addEventListener("change", (event) => {
    if (event.target instanceof HTMLInputElement && event.target.name === "pf-bot-review-option") updateCallback();
  });
  message.addEventListener("input", updateCallback);
  form.querySelector<HTMLButtonElement>("[data-bot-review-clear]")?.addEventListener("click", () => {
    const choice = selected();
    if (choice) choice.checked = false;
    updateCallback();
    message.focus();
  });
  form.onsubmit = (event) => {
    event.preventDefault();
    if (dialog.dataset.pending === "true" || signal.aborted) return;
    if (state.kind === "stale") {
      void run(reopen);
      return;
    }
    if (state.kind === "uncertain") {
      const { answer } = state;
      void run(async () => {
        setBotDialogNotice(dialog, context.t("cli.botReviewChecking"));
        const result = await check(answer);
        await settle(result, answer);
        if (result === "pending" && isBotDialogOpen(dialog) && !signal.aborted)
          setBotDialogNotice(dialog, context.t("cli.botReviewRetryReady"));
      });
      return;
    }
    const answer = answerFromForm();
    if (!answer) return;
    void run(async () => {
      setBotDialogNotice(dialog, context.t("cli.botSubmitting"));
      await submit(answer);
    });
  };
}
