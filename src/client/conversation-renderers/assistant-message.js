// @ts-check

import { setMessageHtml } from "../i18n/index.js";
import { setConversationContent } from "../conversation-presentation/content.js";
import { requireElement } from "../core/dom.js";
import {
  agentMessageText,
  renderAssistantMarkdown,
  renderItemImages,
} from "../conversation-presentation/deferred-markdown.js";

// Owns this element type; identity, transactions and lifecycle belong to the caller.
/** @param {Pick<import("./types.js").ConversationRendererServices, "turnFramesPort" | "identityPort" | "timingPort">} services */
export function createAssistantMessageRenderer({ turnFramesPort, identityPort, timingPort }) {
  return {
    id: "assistant-message",
    types: ["agentMessage"],
    /** @param {import("./types.js").ConversationRenderContext} context */
    render({ item, turnId, root, element }) {
      let el = element;
      if (!el) {
        el = document.createElement("div");
        setMessageHtml(el, '<div class="message-text"></div>');
      }
      const timeline = turnFramesPort.ensureTurnTimeline(turnId, root),
        body = requireElement(".message-text", el),
        text = agentMessageText(item, body.dataset.raw ?? ""),
        cwd = identityPort.imageCwd(item),
        receivedTimestamp =
          item.receivedAt ??
          item.completedAt ??
          (item.phase === "final_answer" ? timeline.dataset.turnCompletedAt : null) ??
          el.dataset.messageTimestamp ??
          Date.now() / 1000;
      el.dataset.messageTimestamp = String(timingPort.timestampSeconds(receivedTimestamp) || Date.now() / 1000);
      timingPort.setMessageTime(el, el.dataset.messageTimestamp, "Received at {time}");
      identityPort.placeAgentMessage(el, item, timeline);
      body.dataset.remoteSuggestions = "";
      body.dataset.raw = text;
      setConversationContent(
        body,
        renderAssistantMarkdown(text, { cwd }) +
          renderItemImages(item, { cwd, className: "message-image-grid structured-message-images", excludeText: text }),
      );
      const trigger = document.querySelector('[data-composer-control="add"]');
      for (const code of body.querySelectorAll("pre > code")) {
        if (/^language-(bash|sh|shell|zsh)$/.test(code.className))
          trigger?.dispatchEvent(new CustomEvent("panda-ssh-suggestion", { detail: code }));
      }
      timingPort.syncWorkedForDivider(turnId);

      return el;
    },
  };
}
