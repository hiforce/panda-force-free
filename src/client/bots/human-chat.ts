import type { BotChatMessage, BotChatSnapshot } from "../../shared/bots/workspace.js";
import { localizeAttribute, setMessageHtml } from "../i18n/index.js";
import { busyIndicator } from "../ui/busy-indicator.js";
import { botDialog, dialogPending } from "./dialog.js";
import { botUi, type BotContext } from "./ui.js";
import { bindBotCopy } from "./reply-content.js";
import { createBotComposerContext } from "./chat-composer-context.js";
import { codexIcon } from "../core/codex-icons.js";
import { createConversationViewport } from "../conversation-interactions/viewport.js";
import { BotChatHistory } from "./human-chat-history.js";
import { createBotChatHistoryView } from "./human-chat-history-view.js";
import { createBotChatSender, type BotChatDraft } from "./human-chat-sender.js";

export type { BotChatDraft } from "./human-chat-sender.js";

/** Drafts belong to one authenticated workspace; an ambiguous send retains its original request key. */
export function createBotHumanChat(
  context: BotContext,
  host: HTMLElement,
  botId: string,
  botName: string,
  draft: BotChatDraft,
  identity: string,
  actionsHost: HTMLElement,
) {
  const { h, button, attributes } = botUi(context.t),
    base = "/" + botId + "/chat";
  const conversation = new BotChatHistory((query) => context.api(base + query));
  let paging = false;
  let composing = false;
  setMessageHtml(
    host,
    `<section class="bot-human-chat"><div data-chat-actions>${button("bots.copyConversation", "data-copy-conversation disabled", false, "copy")}${button("bots.clearChat", "data-clear disabled", false, "trash")}</div><div class="bot-chat-cleanup" data-cleanup role="status" hidden></div><div class="bot-chat-viewport"><div class="bot-chat-history conversation-scroll-region" role="log" aria-live="polite" aria-relevant="additions" tabindex="0" ${attributes("aria-label", "bots.chat")} data-history></div><button type="button" class="conversation-scroll-bottom bot-chat-jump" data-chat-latest ${attributes("aria-label", "common.jumpToLatestMessages")} ${attributes("title", "common.jumpToLatestMessages")} hidden>${codexIcon("chevronsDown")}</button></div><div class="bot-chat-dock"><form class="bot-chat-composer message-composer"><div class="message-composer-body"><div class="composer-attachments" hidden></div><div class="creative-selected-skills"></div><label><span class="sr-only">${h("bots.messageLabel")}</span><textarea class="message-composer-input" data-message rows="3" maxlength="32000" enterkeyhint="send" ${attributes("placeholder", "bots.messagePlaceholder")} required></textarea></label><input type="file" data-chat-files hidden multiple><div class="message-composer-footer"><button type="button" class="add-control" data-composer-control="add">${codexIcon("plus")}</button><div class="composer-right"><p data-reply-status role="status"></p>${button("bots.resolvePreviousSend", "data-send-recovery hidden")}<button class="send-button" type="submit" ${attributes("aria-label", "bots.send")} disabled>${codexIcon("arrowUp")}</button></div></div></div></form></div></section>`,
  );
  const copyFeedback = document.createElement("span");
  copyFeedback.className = "sr-only";
  copyFeedback.setAttribute("role", "status");
  copyFeedback.setAttribute("aria-live", "polite");
  host.append(copyFeedback);
  const copyNotice = (text: string) => {
    copyFeedback.textContent = text;
    if (text !== context.t("common.copied")) context.notice(text);
  };
  const input = host.querySelector<HTMLTextAreaElement>("[data-message]")!,
    submit = host.querySelector<HTMLButtonElement>("[type=submit]")!,
    clear = host.querySelector<HTMLButtonElement>("[data-clear]")!,
    copyConversation = host.querySelector<HTMLButtonElement>("[data-copy-conversation]")!,
    history = host.querySelector<HTMLElement>("[data-history]")!,
    status = host.querySelector<HTMLElement>("[data-reply-status]")!,
    cleanupElement = host.querySelector<HTMLElement>("[data-cleanup]")!,
    form = host.querySelector<HTMLFormElement>("form")!;
  const viewport = createConversationViewport(history, host.querySelector<HTMLButtonElement>("[data-chat-latest]"));
  const actions = host.querySelector<HTMLElement>("[data-chat-actions]")!,
    earlierRow = document.createElement("div");
  earlierRow.className = "bot-chat-earlier";
  setMessageHtml(earlierRow, button("bots.loadEarlier", "data-earlier hidden disabled", false, "chevronsUp"));
  const earlier = earlierRow.querySelector<HTMLButtonElement>("button")!;
  const historyView = createBotChatHistoryView(history, {
    t: context.t,
    botName,
    earlierRow,
    copyNotice,
    retry: retryMessage,
  });
  history.prepend(earlierRow);
  actionsHost.append(actions);
  viewport.bind();
  input.value = draft.text;
  const channel = typeof BroadcastChannel === "function" ? new BroadcastChannel("panda-bot-human-chat") : null;
  let composerContext: ReturnType<typeof createBotComposerContext> | undefined;
  const sender = createBotChatSender(context, base, conversation, draft, {
    composer: () => composerContext,
    readText: () => input.value,
    clearText: () => {
      input.value = "";
    },
    reload: () => reload(),
    updateControls: controls,
    followReply: () => viewport.scrollBottom({ force: true }),
  });
  const { send } = sender;
  composerContext = createBotComposerContext(form, draft, context, controls);
  function controls() {
    const { generation, busy, hasMore } = conversation.current;
    const { sending } = sender;
    submit.disabled = !generation || sending || busy || !input.value.trim() || composerContext?.ready() === false;
    if (sending !== submit.hasAttribute("aria-busy")) {
      if (sending) submit.setAttribute("aria-busy", "true");
      else submit.removeAttribute("aria-busy");
      setMessageHtml(submit, sending ? busyIndicator : codexIcon("arrowUp"));
      localizeAttribute(submit, "aria-label", sending ? "bots.sending" : "bots.send", {}, context.t);
    }
    composerContext?.lock(sending || Boolean(draft.uncertain));
    clear.disabled = !generation;
    copyConversation.disabled =
      !generation || !conversation.records.size || copyConversation.getAttribute("aria-busy") === "true";
    earlier.disabled = !hasMore || paging;
    earlierRow.hidden = !hasMore;
    earlier.hidden = !hasMore;
    host.querySelector<HTMLButtonElement>("[data-send-recovery]")!.hidden = !draft.uncertain || sending;
    status.classList.toggle("sr-only", sending);
    status.textContent = sending ? context.t("bots.sending") : busy ? context.t("bots.replying") : "";
  }
  function adoptGeneration(next: number) {
    viewport.resetAutoScroll();
    if (draft.generation && draft.generation !== next) {
      sender.discardDraft();
      context.notice(context.t("bots.clearedElsewhere"));
    }
    draft.generation = next;
  }
  function retryMessage(message: BotChatMessage) {
    const previous = [...conversation.records.values()].find(
      (candidate) => candidate.sequence === message.sequence - 1 && candidate.role === "user",
    );
    if (!previous) return;
    void context.execute(() =>
      send(previous.text, true, {
        attachments: (previous.materials ?? []).map((material) => ({ materialId: material.id })),
        selections: (previous.skills ?? []).map((skill) => skill.selection),
      }),
    );
  }
  function accept(snapshot: BotChatSnapshot, older = false) {
    viewport.preserveReadingPosition(() => renderSnapshot(snapshot, older), { follow: !older });
  }
  function renderSnapshot(snapshot: BotChatSnapshot, older: boolean) {
    const change = conversation.merge(snapshot, older);
    if (!change) return;
    if (change.generationChanged || change.replaced) historyView.clear();
    if (change.generationChanged) adoptGeneration(snapshot.generation);
    const { cleanup, busy } = conversation.current;
    sender.confirmReceived(snapshot.messages);
    cleanupElement.hidden = cleanup === "ready";
    setMessageHtml(
      cleanupElement,
      cleanup === "ready"
        ? ""
        : `${h(cleanup === "pending" ? "bots.cleanupPending" : "bots.cleanupBlocked")}${cleanup === "blocked" ? button("bots.retryCleanup", "data-retry-cleanup") : ""}`,
    );
    cleanupElement.querySelector<HTMLButtonElement>("button")?.addEventListener("click", () => {
      void context.execute(async () => {
        await context.api(base + "/cleanup/retry", "POST", {});
        await reload();
      });
    });
    historyView.draw(conversation.records, sender.sending, busy);
    controls();
  }
  const reload = (passive = false) => conversation.reload(passive, accept);
  host.querySelector<HTMLButtonElement>("[data-send-recovery]")!.onclick = () => {
    if (draft.uncertain) void context.execute(() => send(draft.uncertain!.text, true));
  };
  input.oninput = () => {
    draft.text = input.value;
    controls();
  };
  input.addEventListener("compositionstart", () => {
    composing = true;
  });
  input.addEventListener("compositionend", () => {
    composing = false;
  });
  input.onblur = () => {
    composing = false;
  };
  input.onkeydown = (event) => {
    if (event.key !== "Enter" || event.shiftKey || composing || event.isComposing || event.keyCode === 229) return;
    event.preventDefault();
    if (!event.repeat && !submit.disabled) form.requestSubmit();
  };
  form.onsubmit = (event) => {
    event.preventDefault();
    void context.execute(() => send());
  };
  bindBotCopy(
    copyConversation,
    () => conversation.transcript(botName, () => context.t("bots.userRole")),
    context.t,
    copyNotice,
    () => conversation.active && !!conversation.current.generation && !!conversation.records.size,
  );
  earlier.onclick = () => {
    if (paging || !conversation.current.hasMore) return;
    paging = true;
    controls();
    void context.execute(async () => {
      try {
        await conversation.earlier((snapshot) => accept(snapshot, true));
      } finally {
        paging = false;
        controls();
      }
    });
  };
  clear.onclick = () => {
    const expected = conversation.current.generation,
      requestId = crypto.randomUUID(),
      dialog = botDialog(
        host,
        context,
        "bots.clearTitle",
        "bots.clearHint",
        `<div class="bot-dialog-actions">${button("bots.clearConfirm", "data-confirm-clear", true)}</div>`,
      );
    dialog.querySelector<HTMLButtonElement>("[data-confirm-clear]")!.onclick = () => {
      if (dialog.dataset.pending === "true") return;
      void context.execute(async () => {
        dialogPending(dialog, true);
        try {
          const result = await context.api<{ generation: number }>(base + "/clear", "POST", {
            requestId,
            generation: expected,
          });
          if (!conversation.active) return;
          sender.discardDraft();
          const next = Math.max(conversation.current.generation, result.generation);
          conversation.reset(next);
          historyView.clear();
          adoptGeneration(next);
          channel?.postMessage({ identity, botId });
          dialog.close();
          await reload();
          context.notice(context.t("bots.chatCleared"));
        } catch (error) {
          if (conversation.active) await reload();
          throw error;
        } finally {
          dialogPending(dialog, false);
        }
      });
    };
  };
  if (channel)
    channel.onmessage = (event) => {
      if (event.data?.identity !== identity || event.data?.botId !== botId || !conversation.active) return;
      sender.discardDraft();
      conversation.reset(0);
      historyView.clear();
      draft.generation = 0;
      controls();
      context.notice(context.t("bots.clearedElsewhere"));
      void context.execute(reload);
    };
  return {
    reload,
    hide() {
      conversation.close();
      draft.text = input.value;
      channel?.close();
      composerContext?.dispose();
      viewport.dispose();
      actions.remove();
    },
  };
}
