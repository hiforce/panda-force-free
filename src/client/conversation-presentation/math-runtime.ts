import katex from "katex";
export function formulaHtml(formula: string, displayMode: boolean) {
  return katex.renderToString(formula, { displayMode, throwOnError: false, strict: "ignore" });
}
