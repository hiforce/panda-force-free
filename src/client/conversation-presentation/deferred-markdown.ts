import { requireVendorStyle } from "../core/vendor-style.js";
import { renderMarkdown, escapeHtml, type FormulaRenderer } from "./markdown-core.js";
import { sanitizeRichText } from "../core/html-safety.js";
import { setMessageHtml } from "../i18n/index.js";
import { LazyRuntime } from "../core/lazy-runtime.js";
import { isModuleNetworkError } from "../core/module-network-error.js";
import { reportDiagnostic } from "../../shared/diagnostics.js";
export * from "./markdown-core.js";

const math = new LazyRuntime({
  prime: async () => {},
  evaluate: (entry) =>
    entry ? import("/conversation-math.bundle.js?retry=1") : import("/conversation-math.bundle.js"),
  isTransferFailure: isModuleNetworkError,
});
let ready: FormulaRenderer | undefined;
let pending: Promise<void> | undefined;
const waiting = new Map<string, { formula: string; display: boolean }>();

// A fresh token per render prevents a late result from replacing a newer stream fragment.
function deferred(formula: string, display: boolean) {
  if (ready) return ready(formula, display);
  requireVendorStyle("/vendor/katex/katex.min.css");
  const token = Array.from(crypto.getRandomValues(new Uint32Array(4))).join("-");
  waiting.set(token, { formula, display });
  pending ??= math
    .load()
    .then((module) => {
      ready = module.formulaHtml;
      for (const target of document.querySelectorAll<HTMLElement>("[data-math-pending]")) {
        const value = waiting.get(target.dataset.mathPending!);
        if (!value) continue;
        delete target.dataset.mathPending;

        setMessageHtml(target, sanitizeRichText(ready(value.formula, value.display), { allowStyles: true }));
      }
    })
    .catch((error) => reportDiagnostic("conversation/math", error))
    .finally(() => {
      pending = undefined;
      waiting.clear();
    });
  const delimiter = display ? "$$" : "$";
  return `<span data-math-pending="${token}">${delimiter}${escapeHtml(formula)}${delimiter}</span>`;
}
export const renderAssistantMarkdown = renderMarkdown.bind(null, deferred);
