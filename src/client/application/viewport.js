// @ts-check

import { createConversationViewport } from "../conversation-interactions/viewport.js";

/** @param {import("./ports.js").FeatureOptions<"$", never, "viewport">} options */
export function assembleViewport({ $ }) {
  return createConversationViewport($("#conversation"), $("#conversationScrollBottom"));
}
