import type { BotChannelMessage, BotSourceItem } from "../../shared/bots/integrations.js";
import { escapeHtml as e } from "../../shared/html.js";
import { botDialog, dialogPending } from "./dialog.js";
import { botUi, type BotContext } from "./ui.js";

export function confirmBotRun(dialogHost: HTMLElement, context: BotContext, run: () => Promise<void>) {
  const { button } = botUi(context.t);
  const dialog = botDialog(
    dialogHost,
    context,
    "bots.runNow",
    "bots.runConfirm",
    button("bots.runNow", "data-confirm-run", true),
  );
  dialog.querySelector<HTMLButtonElement>("[data-confirm-run]")!.onclick = () =>
    void context.execute(async () => {
      dialogPending(dialog, true);
      try {
        await run();
        dialog.close();
      } finally {
        dialogPending(dialog, false);
      }
    });
}

export async function showBotPreview(dialogHost: HTMLElement, context: BotContext, path: string, signal: AbortSignal) {
  const { h } = botUi(context.t);
  try {
    const value = await context.api<{ items: BotSourceItem[]; limited: boolean }>(path, "GET", undefined, signal);
    if (signal.aborted) return;
    botDialog(
      dialogHost,
      context,
      "bots.previewItems",
      "bots.previewHint",
      `${value.limited ? `<p>${h("bots.previewLimited")}</p>` : ""}${value.items.map((item) => `<article class="bot-channel-message"><h3 data-i18n-ignore>${e(item.title)}</h3><p class="bot-channel-text" data-i18n-ignore>${e(item.text)}</p><a href="${e(item.url)}" target="_blank" rel="noreferrer" data-i18n-ignore>${e(item.url)}</a></article>`).join("") || h("bots.noResults")}`,
    );
  } catch (error) {
    if (!signal.aborted) throw error;
  }
}

export function openBotReply(
  dialogHost: HTMLElement,
  context: BotContext,
  message: BotChannelMessage,
  path: string,
  refresh: () => Promise<void>,
) {
  const draft = message.reply;
  if (!draft) return;
  const { h } = botUi(context.t);
  const requestId = crypto.randomUUID(),
    dialog = botDialog(
      dialogHost,
      context,
      "bots.sendReply",
      "bots.replyConfirm",
      `<form class="wb-form"><p>${h("bots.recipient")}: <strong data-i18n-ignore>${e(draft.to)}</strong></p><label class="wb-field"><span>${h("bots.replyDraft")}</span><textarea name="reply" required maxlength="10000" rows="8"></textarea></label><button class="wb-button primary" type="submit">${h("bots.sendReply")}</button></form>`,
    ),
    form = dialog.querySelector<HTMLFormElement>("form")!,
    input = form.querySelector<HTMLTextAreaElement>("textarea")!;
  input.value = draft.text;
  let uncertain: string | undefined;
  form.onsubmit = (event) => {
    event.preventDefault();
    if (dialog.dataset.pending === "true") return;
    uncertain ??= input.value;
    void context.execute(async () => {
      dialogPending(dialog, true);
      try {
        await context.api(path + "/channel/" + encodeURIComponent(message.id) + "/send", "POST", {
          requestId,
          text: uncertain,
          confirm: true,
        });
        dialog.close();
        void context.execute(refresh);
      } catch (error) {
        if (
          error instanceof Error &&
          ["invalidDelivery", "notFound", "connectionUnavailable", "conflict", "deliveryCannotRetry"].includes(
            error.message,
          )
        )
          uncertain = undefined;
        throw error;
      } finally {
        dialogPending(dialog, false);
        input.readOnly = !!uncertain;
      }
    });
  };
}
