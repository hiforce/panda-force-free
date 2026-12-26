// @ts-check

import { setConversationContent } from "../conversation-presentation/content.js";
import { requireElement } from "../core/dom.js";
import { renderItemImages } from "../conversation-presentation/markdown-core.js";

// Owns this element type; identity, transactions and lifecycle belong to the caller.
/** @param {Pick<import("./types.js").ConversationRendererServices, "turnFramesPort" | "identityPort">} services */
export function createGeneratedImageRenderer({ turnFramesPort, identityPort }) {
  return {
    id: "generated-image",
    types: ["imageGeneration"],
    /** @param {import("./types.js").ConversationRenderContext} context */
    render({ item, turnId, root, element }) {
      let el = element;
      if (!el) {
        el = document.createElement("div");
        el.className = "assistant-generated-image";
      }
      if (!root.contains(el))
        requireElement(".turn-event-stream", turnFramesPort.ensureTurnTimeline(turnId, root)).append(el);
      const html = renderItemImages(item, {
        cwd: identityPort.imageCwd(item),
        className: "generated-image-grid",
        thumbnail: true,
      });
      setConversationContent(
        el,
        html ||
          `<div class="generated-image-pending ${item.status === "inProgress" ? "loading-shimmer" : ""}">${item.status === "failed" ? "Image generation failed" : "Generating image"}</div>`,
      );

      return el;
    },
  };
}
