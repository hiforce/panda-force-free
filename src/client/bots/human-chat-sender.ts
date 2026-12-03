import type { BotChatMessage, BotChatSubmission } from "../../shared/bots/workspace.js";
import type { BotComposerDraft, createBotComposerContext } from "./chat-composer-context.js";
import type { BotChatHistory } from "./human-chat-history.js";
import type { BotContext } from "./ui.js";

export interface BotChatDraft extends BotComposerDraft {
  text: string;
  generation: number;
  uncertain?: BotChatSubmission;
}

interface BotChatSenderPorts {
  composer(): ReturnType<typeof createBotComposerContext> | undefined;
  readText(): string;
  clearText(): void;
  reload(): Promise<void>;
  updateControls(): void;
  followReply(): void;
}

const definitiveSendErrors = new Set([
  "invalidInput",
  "chatContextUnavailable",
  "runtimeSelectionUnavailable",
  "chatBusy",
  "staleConversation",
  "idempotencyConflict",
  "forbidden",
  "notFound",
]);

/** Retains the exact request identity until a definitive rejection or a matching server acknowledgement. */
export function createBotChatSender(
  context: Pick<BotContext, "api" | "execute" | "notice" | "t">,
  path: string,
  conversation: BotChatHistory,
  draft: BotChatDraft,
  ports: BotChatSenderPorts,
) {
  let sending = false;
  function discardDraft() {
    draft.text = "";
    draft.uncertain = undefined;
    ports.clearText();
    ports.composer()?.clear();
  }
  function confirmReceived(messages: readonly BotChatMessage[]) {
    const pending = draft.uncertain;
    if (pending && messages.some((message) => message.requestId === pending.requestId)) {
      const text = pending.text;
      ports.composer()?.accepted(pending);
      draft.uncertain = undefined;
      context.notice("");
      if (ports.readText().trim() === text) {
        ports.clearText();
        draft.text = "";
      }
    }
  }
  async function send(
    override?: string,
    retry = false,
    priorContext?: Pick<BotChatSubmission, "attachments" | "selections">,
  ) {
    const { generation, busy } = conversation.current;
    if (!conversation.active || !generation || sending || busy) return;
    const text = (override ?? ports.readText()).trim();
    if (!text || (!retry && ports.composer()?.ready() === false)) return;
    if (draft.uncertain && (draft.uncertain.text !== text || draft.uncertain.generation !== generation)) {
      context.notice(context.t("bots.resolveSend"));
      await context.execute(ports.reload);
      return;
    }
    const body = draft.uncertain ?? {
      requestId: crypto.randomUUID(),
      generation,
      text,
      ...(priorContext ?? ports.composer()?.read()),
    };
    draft.uncertain = body;
    sending = true;
    ports.updateControls();
    const current = conversation.capture();
    try {
      await context.api(path, "POST", body);
      if (!current()) return;
      draft.uncertain = undefined;
      if (!retry && ports.readText().trim() === text) {
        ports.clearText();
        draft.text = "";
      }
      ports.composer()?.accepted(body);
      conversation.replyPending();
      context.notice("");
      await ports.reload();
      if (current()) ports.followReply();
    } catch (error) {
      if (current()) {
        const code = error instanceof Error ? error.message : "";
        if (definitiveSendErrors.has(code)) draft.uncertain = undefined;
        await context.execute(ports.reload);
        if (
          conversation.records.size &&
          [...conversation.records.values()].some((message) => message.requestId === body.requestId)
        ) {
          context.notice("");
          return;
        }
        throw error;
      }
    } finally {
      if (conversation.active) {
        sending = false;
        ports.updateControls();
      }
    }
  }
  return {
    send,
    confirmReceived,
    discardDraft,
    get sending() {
      return sending;
    },
  };
}
