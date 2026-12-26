// @ts-check

import { createConversationRendererRegistry } from "./registry.js";
import { createUserMessageRenderer } from "./user-message.js";
import { createAssistantMessageRenderer } from "./assistant-message.js";
import { createGeneratedImageRenderer } from "./generated-image.js";
import { createQuestionRenderer } from "./question.js";
import { createActivityMessageRenderer } from "./activity-message.js";
import { createViewedImageRenderer } from "./viewed-image.js";

// This is the only registration list for built-in conversation elements.
/** @param {import("./types.js").ConversationRendererServices} services */
export function createBuiltinConversationRenderers(services) {
  return createConversationRendererRegistry([
    createQuestionRenderer(services),
    createUserMessageRenderer(services),
    createAssistantMessageRenderer(services),
    createGeneratedImageRenderer(services),
    createViewedImageRenderer(services),
    createActivityMessageRenderer(services),
  ]);
}
