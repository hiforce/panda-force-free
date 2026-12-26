import { renderMarkdown } from "./markdown-core.js";
import { formulaHtml } from "./math-runtime.js";
export * from "./markdown-core.js";

// Standalone previews and synchronous consumers need complete markup before insertion.
export const renderAssistantMarkdown = renderMarkdown.bind(null, formulaHtml);
