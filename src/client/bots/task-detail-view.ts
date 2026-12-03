import { botTaskState, botCallbackStatus, botTaskDecision } from "../../shared/bots/task-state.js";
import { botTaskAction } from "../../shared/bots/actions.js";
import type { BotReview, BotTask } from "../../shared/bots/contracts.js";
import type { Translate } from "../../shared/i18n/messages.js";
import { escapeHtml as e } from "../../shared/html.js";
import { botUi, botDate, botDecisionLabel, statusIds } from "./ui.js";

export interface BotTaskDetail {
  task: BotTask;
  events: Array<{ createdAt: number; kind: string; detail: string }>;
}

export function botTaskActionName(task: BotTask, actionId: string | null, t: Translate) {
  const action = botTaskAction(task, actionId);
  return (task.input.actions !== undefined && action?.label) || botDecisionLabel(actionId, t);
}

export function botCallbackHtml(task: BotTask, actionId: string | null, t: Translate) {
  const { h } = botUi(t);
  const action = actionId ? botTaskAction(task, actionId) : undefined,
    callback = action?.callback;
  if (!callback) return "";
  const assertion = callback.success
    ? `<dt>${h("cli.botCallbackAssertion")}</dt><dd data-i18n-ignore>${e(callback.success.path)} = ${e(JSON.stringify(callback.success.equals))}</dd>`
    : "";
  return (
    `<details class="bot-task-context bot-action-callback"><summary>${h("cli.botCallbackUrl")}: <span data-i18n-ignore>${e(botTaskActionName(task, actionId, t))}</span></summary>` +
    `<dl><dt>${h("cli.botCallbackUrl")}</dt><dd data-i18n-ignore>${e(callback.url)}</dd>` +
    `<dt>${h("cli.botCallbackBody")}</dt><dd><pre data-i18n-ignore>${e(JSON.stringify(callback.body, null, 2))}</pre></dd>${assertion}</dl></details>`
  );
}

function botReviewFormHtml(review: BotReview, t: Translate) {
  const { h, reasonHtml, button } = botUi(t);
  const options = review.options.map(
    (option) =>
      `<label class="bot-review-option"><input type="radio" name="pf-bot-review-option" value="${e(option.id)}"><span data-i18n-ignore>${e(option.label)}</span></label>`,
  );
  return (
    `<form data-bot-review class="bot-review-form wb-form"><fieldset class="bot-review-options"><legend>${h("cli.botReviewQuestion")}</legend>` +
    `<p class="bot-review-question" >${review.question ? reasonHtml(review.question) : h("cli.botReviewLegacyQuestion")}</p>${options.join("")}</fieldset>` +
    `<label class="wb-field"><span>${h("cli.botReviewDirection")}</span><textarea name="pf-bot-review-message" rows="3" maxlength="4000" aria-describedby="botReviewDirectionHint"></textarea>` +
    `<small id="botReviewDirectionHint">${h(review.options.length ? "cli.botReviewDirectionHint" : "cli.botReviewLegacyHint")}</small></label><div data-bot-review-callback></div>` +
    `<div class="bot-record-actions"><button type="submit" class="wb-button primary" data-bot-review-submit>${h("cli.botReviewContinue")}</button>${review.options.length ? button("cli.botReviewClearChoice", "data-bot-review-clear") : ""}</div></form>`
  );
}

function botReviewHistoryHtml(task: BotTask, t: Translate) {
  const { h } = botUi(t);
  return task.reviewHistory?.length
    ? `<details class="bot-task-context bot-review-history"><summary>${h("cli.botReviewHistory")}</summary><ol>${task.reviewHistory.map((item) => `<li><p class="bot-review-question" data-i18n-ignore>${e(item.question)}</p>${item.answer.optionId ? `<p data-i18n-ignore>${e(item.options.find((option) => option.id === item.answer.optionId)?.label ?? item.answer.optionId)}</p>` : ""}${item.answer.message ? `<p data-i18n-ignore>${e(item.answer.message)}</p>` : ""}<time>${e(botDate(item.answer.at))}</time></li>`).join("")}</ol></details>`
    : "";
}

function botTaskEventsHtml(events: BotTaskDetail["events"], t: Translate) {
  const { h, reasonHtml } = botUi(t);
  return `<details class="bot-task-history"><summary>${h("cli.botHistory")}</summary><ol>${events.map((event) => `<li><time>${e(botDate(event.createdAt))}</time><div><strong>${e(Object.hasOwn(statusIds, event.kind) ? t(statusIds[event.kind as keyof typeof statusIds]) : event.kind)}</strong><p>${reasonHtml(event.detail)}</p></div></li>`).join("")}</ol></details>`;
}

function botTaskCommandsHtml(task: BotTask, t: Translate) {
  const { button } = botUi(t);
  const state = botTaskState(task);
  return `<footer class="bot-dialog-actions"><div class="bot-record-actions">${button("cli.botDeleteRecord", `data-delete-record="${e(task.id)}" ${task.status === "running" ? "disabled" : ""}`, false, "trash")}</div><div class="bot-record-actions">${["created", "running"].includes(state) ? button("cli.botSuspend", 'data-action="suspend"') : ""}${task.status === "suspended" || (task.failure === "execution" && state === "error") ? button("cli.botTaskResume", 'data-action="resume"') : ""}${!["finished", "canceled"].includes(state) ? button("cli.botCancel", 'data-action="cancel"') : ""}${["callback_failed", "callback_unknown"].includes(task.status) ? button("cli.botRetry", 'data-action="retry"', true) : ""}</div></footer>`;
}

export function botTaskDetailHtml({ task, events }: BotTaskDetail, review: BotReview, t: Translate) {
  const { h, reasonHtml, badge, outcome } = botUi(t);
  const resultCard = `<section class="bot-decision"><h3>${h("cli.botResult")}</h3>${outcome(task)}<h3>${h("cli.botDecision")}</h3><p>${reasonHtml(task.reason)}</p></section>`;
  const decision =
    task.status === "review"
      ? botReviewFormHtml(review, t) +
        `<details class="bot-task-context"><summary>${h("cli.botDecision")}</summary>${resultCard}</details>`
      : resultCard;
  const callbackStatus = {
    "not-required": "cli.botCallbackNotRequired",
    "not-configured": "cli.botCallbackRequired",
    pending: "cli.botCallbackPending",
    succeeded: "cli.botCallbackSucceeded",
    failed: "cli.botCallbackFailed",
    unknown: "cli.botCallbackUnknown",
    "not-sent": "cli.botCallbackNotSent",
  } as const;
  const images = task.input.input.images.map(
    (url) => `<li><a href="${e(url)}" target="_blank" rel="noopener noreferrer" data-i18n-ignore>${e(url)}</a></li>`,
  );
  return [
    task.title ? `<h3 class="bot-task-title" data-i18n-ignore>${e(task.title)}</h3>` : "",
    `<div class="bot-detail-summary">${badge(task)}<code data-i18n-ignore>${e(task.externalTaskId)}</code></div>`,
    decision,
    `<p class="bot-callback-state">${h("cli.botCallbackState")}: ${h(callbackStatus[botCallbackStatus(task)])}</p>`,
    `<section class="bot-source"><h3>${h("cli.botTaskSource")}</h3><div data-i18n-ignore>${e(task.input.input.text)}</div>`,
    images.length ? `<h4>${h("cli.botImages")}</h4><ul>${images.join("")}</ul>` : "",
    "</section>",
    `<details class="bot-task-context"><summary>${h("cli.botTaskContext")}</summary><dl><dt>${h("cli.botInstructions")}</dt><dd data-i18n-ignore>${e(task.input.instructions)}</dd></dl></details>`,
    task.imageEvidence
      ? `<details class="bot-task-context"><summary>${h("cli.botImageObservations")}</summary><p data-i18n-ignore>${e(task.imageEvidence.observations)}</p><time>${e(botDate(task.imageEvidence.verifiedAt))}</time></details>`
      : "",
    botCallbackHtml(task, botTaskDecision(task), t),
    botReviewHistoryHtml(task, t),
    botTaskEventsHtml(events, t),
    botTaskCommandsHtml(task, t),
  ].join("");
}
