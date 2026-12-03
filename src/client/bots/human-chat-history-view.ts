import type { BotChatMessage } from "../../shared/bots/workspace.js";
import { escapeHtml as e } from "../../shared/html.js";
import type { MessageId, Translate } from "../../shared/i18n/messages.js";
import { localizedText } from "../../shared/presentation/localized.js";
import { codexIcon } from "../core/codex-icons.js";
import { setMessageHtml } from "../i18n/index.js";
import { botDate, botUi } from "./ui.js";
import { bindBotCopy, bindBotReplyContent, botReplyHtml, botReplyParts } from "./reply-content.js";

const failure: Record<string, MessageId> = {
  interrupted: "bots.failureInterrupted",
  rateLimited: "bots.failureRateLimited",
  authentication: "bots.failureAuthentication",
  unavailable: "bots.failureUnavailable",
  failed: "bots.failureFailed",
};

interface HistoryViewOptions {
  t: Translate;
  botName: string;
  earlierRow: HTMLElement;
  copyNotice(text: string): void;
  retry(message: BotChatMessage): void;
}

export function createBotChatHistoryView(history: HTMLElement, options: HistoryViewOptions) {
  const { t, botName, earlierRow, copyNotice, retry } = options;
  const { h, button, attributes } = botUi(t);
  const elements = new Map<string, HTMLElement>();
  const fingerprints = new Map<string, string>();
  function clear() {
    elements.clear();
    fingerprints.clear();
    history.replaceChildren();
  }
  function draw(messages: ReadonlyMap<string, BotChatMessage>, sending: boolean, busy: boolean) {
    if (history.firstElementChild !== earlierRow) history.prepend(earlierRow);
    const ordered = [...messages.values()].sort((a, b) => a.sequence - b.sequence);
    history.querySelector("[data-chat-empty]")?.remove();
    if (!ordered.length)
      setMessageHtml(history, `<p class="bot-chat-empty" data-chat-empty>${h("bots.chatEmpty")}</p>`);
    for (const message of ordered) {
      let element = elements.get(message.id);
      if (!element) {
        element = document.createElement("article");
        element.className = "bot-chat-message";
        element.dataset.messageId = message.id;
        element.dataset.role = message.role;
        elements.set(message.id, element);
        const following = [...history.children].find(
          (el) => (messages.get((el as HTMLElement).dataset.messageId ?? "")?.sequence ?? 0) > message.sequence,
        );
        history.insertBefore(element, following ?? null);
      }
      const fingerprint = JSON.stringify(message);
      if (fingerprints.get(message.id) === fingerprint) continue;
      const parts = message.role === "assistant" ? botReplyParts(message.text) : [];
      setMessageHtml(
        element,
        `<header><strong>${message.role === "user" ? h("bots.userRole") : `<span data-i18n-ignore>${e(botName)}</span>`}</strong><time datetime="${new Date(message.createdAt).toISOString()}">${e(botDate(message.createdAt))}</time><span class="bot-chat-message-actions">${button("files.copy", `data-copy-message ${attributes("aria-label", message.role === "user" ? "common.copyMessage" : "bots.copyReply")} ${message.text ? "" : "disabled"}`, false, "copy")}</span></header><div class="bot-chat-text" data-i18n-ignore>${message.role === "user" ? e(message.text).replaceAll("\n", "<br>") + botMessageContext(message) : botReplyHtml(parts, t)}</div>${message.status === "queued" || message.status === "running" ? `<p class="bot-hint">${h(message.status === "queued" ? "bots.waitingReply" : "bots.replying")}</p>` : message.status === "error" ? `<p class="bot-hint">${h(failure[message.failure ?? "failed"] ?? "bots.failureFailed")}</p>${button("bots.retryReply", "data-retry-reply")}` : ""}`,
      );
      bindBotReplyContent(element, parts, t, copyNotice);
      bindBotCopy(element.querySelector<HTMLButtonElement>("[data-copy-message]")!, () => message.text, t, copyNotice);
      element.querySelector<HTMLButtonElement>("[data-retry-reply]")?.addEventListener("click", () => retry(message));
      fingerprints.set(message.id, fingerprint);
    }
    for (const retry of history.querySelectorAll<HTMLButtonElement>("[data-retry-reply]"))
      retry.disabled = sending || busy;
  }
  return { clear, draw };
}

/** History uses owner-protected immutable originals; generated documents remain conversation content. */
function botMessageContext(message: BotChatMessage) {
  const materials = (message.materials ?? []).map(
    (material) =>
      `<a class="bot-chat-material" href="/api/chat-materials/original?id=${encodeURIComponent(material.id)}" target="_blank" rel="noopener noreferrer" download="${e(material.name)}">${codexIcon(material.kind === "image" ? "image" : "file")}<span data-i18n-ignore>${e(material.name)}</span></a>`,
  );
  const skills = (message.skills ?? []).map(
    (skill) =>
      `<span class="bot-chat-material">${codexIcon("sparkles")}<span data-i18n-ignore>${e(localizedText(skill.name, document.documentElement.lang))}</span></span>`,
  );
  return materials.length || skills.length
    ? `<div class="bot-chat-materials">${materials.join("")}${skills.join("")}</div>`
    : "";
}
