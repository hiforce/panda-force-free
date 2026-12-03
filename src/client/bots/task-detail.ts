import { botTaskDecision } from "../../shared/bots/task-state.js";
import { botTaskReview } from "../../shared/bots/actions.js";
import type { BotTask } from "../../shared/bots/contracts.js";
import type { BotContext } from "./ui.js";
import {
  botDialog,
  closeReplacedBotDialog,
  isBotDialogOpen,
  runBotDialogAction,
  finishBotDialogAction,
  setBotDialogNotice,
} from "./dialog.js";
import { botTaskActionName, botTaskDetailHtml, type BotTaskDetail } from "./task-detail-view.js";
import { bindBotReview } from "./task-review.js";

export async function deleteBotRecord(context: BotContext, id: string, dialog?: HTMLDialogElement) {
  if (!window.confirm(context.t("cli.botConfirmDeleteRecord"))) return;
  if (dialog) {
    await runBotDialogAction(dialog, context, async () => {
      await context.api("/tasks/" + id, "DELETE");
      await finishBotDialogAction(dialog, context, "cli.botRecordDeleted");
    });
    return;
  }
  await context.execute(async () => {
    await context.api("/tasks/" + id, "DELETE");
    await context.reload();
    context.notice(context.t("cli.botRecordDeleted"));
  });
}

function bindTaskCommands(dialog: HTMLDialogElement, task: BotTask, id: string, context: BotContext) {
  dialog.querySelector<HTMLButtonElement>("[data-delete-record]")!.onclick = () =>
    void deleteBotRecord(context, id, dialog);
  for (const button of dialog.querySelectorAll<HTMLButtonElement>("[data-action]")) {
    button.onclick = () => {
      if (!isBotDialogOpen(dialog) || dialog.dataset.pending === "true") return;
      const action = button.dataset.action!;
      const lifecycle = ["cancel", "suspend", "resume"].includes(action);
      if (action === "cancel" && !window.confirm(context.t("cli.botConfirmCancel"))) return;
      if (
        !lifecycle &&
        !window.confirm(
          context.t("cli.botConfirmRetryAction", { action: botTaskActionName(task, botTaskDecision(task), context.t) }),
        )
      )
        return;
      void runBotDialogAction(dialog, context, async () => {
        setBotDialogNotice(dialog, context.t("cli.botSubmitting"));
        await context.api("/tasks/" + id + "/" + action, "POST", lifecycle ? {} : { confirm: true });
        await finishBotDialogAction(
          dialog,
          context,
          lifecycle ? "cli.botLifecycleUpdated" : "cli.botCallbackRetrySubmitted",
        );
      });
    };
  }
}

interface TaskDetailOpener {
  trigger?: HTMLElement;
  signal?: AbortSignal;
  previous?: { dialog: HTMLDialogElement; signal: AbortSignal };
}

async function showBotTask(host: HTMLElement, context: BotContext, id: string, opener: TaskDetailOpener) {
  const { trigger, signal, previous } = opener;
  const readSignal = previous?.signal ?? signal;
  let result: BotTaskDetail;
  try {
    result = await context.api<BotTaskDetail>("/tasks/" + id, "GET", undefined, readSignal);
  } catch (error) {
    if (readSignal?.aborted) return;
    throw error;
  }
  if (!host.isConnected || readSignal?.aborted || (previous && !isBotDialogOpen(previous.dialog))) return;
  if (result.task.id !== id) throw new Error("unavailable");
  const review = botTaskReview(result.task);
  const content = botTaskDetailHtml(result, review, context.t);
  if (previous) closeReplacedBotDialog(previous.dialog);
  const dialog = botDialog(host, context, "cli.botDetails", null, content, trigger);
  dialog.classList.add("bot-detail");
  const lifetime = new AbortController();
  const viewSignal = signal ? AbortSignal.any([signal, lifetime.signal]) : lifetime.signal;
  dialog.addEventListener("close", () => lifetime.abort(), { once: true });
  bindTaskCommands(dialog, result.task, id, context);
  bindBotReview(dialog, context, {
    task: result.task,
    review,
    id,
    signal: viewSignal,
    reopen: () => showBotTask(host, context, id, { trigger, signal, previous: { dialog, signal: viewSignal } }),
  });
}

export function openBotTask(
  host: HTMLElement,
  context: BotContext,
  id: string,
  trigger?: HTMLElement,
  signal?: AbortSignal,
) {
  return showBotTask(host, context, id, { trigger, signal });
}
