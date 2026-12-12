import { spawnSync } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import { join, sep } from "node:path";
import { cssLanguage } from "@codemirror/lang-css";
import { trustedQualityReferences } from "./trusted-baseline.mjs";

/** @param {string} path */
const isStylesheet = (path) => path.endsWith(".css");

export const interfaceStyleFiles = readdirSync("public", { recursive: true, withFileTypes: true })
  .filter((entry) => entry.isFile() && isStylesheet(entry.name))
  .map((entry) => join(entry.parentPath, entry.name).split(sep).join("/"))
  .sort();

const legacyStyleFiles = ["public/style.css", "public/workbench.css"];
const styleBaselineFile = new URL("./interface-style-baseline.json", import.meta.url);

/**
 * @param {import("@lezer/common").SyntaxNode} declaration
 * @param {string} css
 * @returns {string[]}
 */
function declarationScope(declaration, css) {
  const scope = [];
  for (let node = declaration.parent; node?.parent; node = node.parent)
    if (node.name === "Block") scope.push(css.slice(node.parent.from, node.from).trim());
  return scope.reverse();
}

/**
 * Parse declaration values, excluding selector IDs, URL fragments, comments and quoted text.
 * @param {Record<string, string>} files
 * @returns {Record<string, number>}
 */
export function interfaceStyleDebt(files) {
  /** @type {Map<string, number>} */
  const debt = new Map();
  for (const [file, css] of Object.entries(files)) {
    if (!isStylesheet(file)) continue;
    cssLanguage.parser.parse(css).iterate({
      enter(token) {
        const color = token.name === "ColorLiteral";
        if (!color && token.name !== "Important") return;
        const literal = css.slice(token.from, token.to).toLowerCase();
        if (color && !/^#(?:[\da-f]{3}|[\da-f]{4}|[\da-f]{6}|[\da-f]{8})$/.test(literal)) return;
        let declaration = token.node.parent;
        while (declaration && declaration.name !== "Declaration") declaration = declaration.parent;
        if (!declaration?.firstChild) return;
        const field = declaration.firstChild;
        const property = css.slice(field.from, field.to);
        // A theme-owned token defines the palette. Track applications of colors and legacy definitions.
        if (color && file === "public/appearance.css" && property.startsWith("--")) return;
        const value = css
          .slice(field.to, declaration.to)
          .replace(/^\s*:\s*/, "")
          .trim();
        const key = JSON.stringify([
          file,
          declarationScope(declaration, css),
          property,
          color ? "color" : "important",
          value,
          color ? literal : null,
        ]);
        debt.set(key, (debt.get(key) ?? 0) + 1);
      },
    });
  }
  return Object.fromEntries([...debt].sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0)));
}

/**
 * @param {Record<string, number>} actual
 * @param {Record<string, number>} baseline
 * @param {boolean} [exact]
 * @returns {string[]}
 */
export function reviewInterfaceStyleDebt(actual, baseline, exact = true) {
  const failures = [];
  for (const key of new Set([...Object.keys(actual), ...Object.keys(baseline)])) {
    const found = actual[key] ?? 0;
    const allowed = baseline[key] ?? 0;
    if (found <= allowed && (!exact || found === allowed)) continue;
    const [file, scope, property, kind, value] =
      /** @type {[string, string[], string, "color" | "important", string]} */ (JSON.parse(key));
    failures.push(
      `${file}: ${scope.join(" → ")} ${property} ${kind} ${value} has ${found} occurrence(s), expected ${allowed}`,
    );
  }
  return failures;
}

/**
 * @param {string} reference
 * @param {boolean} required
 * @returns {Record<string, number> | null}
 */
function previousInterfaceStyles(reference, required) {
  const tree = spawnSync("git", ["ls-tree", "-r", "--name-only", "-z", reference, "--", "public/"], {
    encoding: "utf8",
  });
  if (tree.status !== 0) {
    if (required) throw new Error("Cannot read interface stylesheets from the required baseline reference");
    return null;
  }
  /** @type {Record<string, string>} */
  const files = {};
  for (const file of tree.stdout.split("\0").filter(isStylesheet)) {
    const result = spawnSync("git", ["show", reference + ":" + file], { encoding: "utf8" });
    if (result.status !== 0) throw new Error(`Cannot read baseline stylesheet ${file}`);
    files[file] = result.stdout;
  }
  return interfaceStyleDebt(files);
}

/**
 * Checks the active shell and feature stylesheet boundaries, not visual taste.
 * @param {Record<string, string>} files
 * @param {Record<string, number>} [baseline]
 */
export function inspectInterfaceStyles(files, baseline = JSON.parse(readFileSync(styleBaselineFile, "utf8"))) {
  const debt = interfaceStyleDebt(files);
  const failures = reviewInterfaceStyleDebt(debt, baseline);
  const owner = "public/workbench-layout.css";
  const tokens = [
    "--pf-page-padding",
    "--pf-page-padding-inline",
    "--workspace-sidebar-default-width",
    "--workspace-sidebar-min-width",
    "--workspace-sidebar-max-width",
    "--workspace-content-min-width",
    "--workspace-session-width",
    "--workspace-document-width",
    "--workspace-settings-width",
    "--workspace-template-width",
  ];
  for (const token of tokens) {
    if (!new RegExp(token + "\\s*:").test(files[owner] || "")) failures.push(`${owner}: missing ${token}`);
    for (const [file, css] of Object.entries(files))
      if (file !== owner && new RegExp(token + "\\s*:").test(css))
        failures.push(`${file}: shell token ${token} has another owner`);
  }
  for (const [file, css] of Object.entries(files)) {
    if (file !== "public/workbench.css" && /scrollbar-(?:color\s*:|width\s*:\s*(?:thin|auto))/.test(css))
      failures.push(`${file}: visible scroll styling belongs to the shared workbench stylesheet`);
    if (file !== "public/appearance.css" && /--pf-scrollbar-[\w-]+\s*:/.test(css))
      failures.push(`${file}: scrollbar palette and size tokens belong to appearance.css`);
  }
  for (const file of [
    "public/settings-workspace.css",
    "public/creative.css",
    "public/gadget.css",
    "public/creation.css",
    "public/bots.css",
    "public/database.css",
    "public/original-storage.css",
    owner,
  ]) {
    const css = (files[file] || "").replace(/\/\*[\s\S]*?\*\//g, "");
    if (/#[a-f\d]{3,8}\b/i.test(css)) failures.push(`${file}: feature color must use a semantic token`);
    for (const [, selector, declarations] of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      if (declarations.includes("!important") && !selector.includes("[hidden]"))
        failures.push(`${file}: specificity escalation outside the hidden-state contract`);
      if (file !== owner && /\.(?:app-shell|topbar|workspace-sidebar-resizer)\b/.test(selector))
        failures.push(`${file}: global shell geometry belongs to ${owner}`);
      if (selector.trim() === ".panda-workspace .conversation-shell" && /container-type\s*:/.test(declarations))
        failures.push(
          `${file}: size containment must stay scoped to reading layouts to preserve editor overlay coordinates`,
        );
    }
  }
  for (const [, selectors = "", declarations = ""] of (files["public/workbench.css"] || "").matchAll(
    /([^{}]+)\{([^{}]*)\}/g,
  ))
    if (
      selectors.split(",").some((selector) => /\.(?:window-brand|top-actions)\s*$/.test(selector)) &&
      declarations.includes("!important")
    )
      failures.push(
        "public/workbench.css: legacy header override prevents the shell from owning responsive visibility",
      );
  for (const [file, selector] of [
    ["public/workbench.css", ".workbench-view"],
    ["public/settings-workspace.css", ".settings-page"],
  ]) {
    if (!file || !selector) continue;
    const css = (files[file] || "").replace(/\/\*[\s\S]*?\*\//g, "");
    let found = false;
    for (const [, selectors = "", declarations = ""] of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      if (!selectors.split(",").some((entry) => entry.trim() === selector)) continue;
      for (const [, property = "", value = ""] of declarations.matchAll(/\b(padding(?:-[a-z-]+)?)\s*:\s*([^;]+);/g)) {
        found = true;
        const expected = property === "padding-inline" ? "var(--pf-page-padding-inline)" : "var(--pf-page-padding)";
        if (value.trim() !== expected) failures.push(`${file}: ${selector} ${property} must share the page gutter`);
      }
    }
    if (!found) failures.push(`${file}: page gutter contract is missing for ${selector}`);
  }
  const selectOwned = [...(files["public/workbench-forms.css"] || "").matchAll(/([^{}]+)\{([^{}]*)\}/g)].some(
    ([, selectors = "", declarations = ""]) =>
      selectors.split(",").some((selector) => selector.trim() === ".wb-select") &&
      declarations.includes("appearance: none"),
  );
  if (!selectOwned) failures.push("Shared select component is missing");
  const counts = Object.fromEntries(legacyStyleFiles.map((file) => [file, { color: 0, important: 0 }]));
  for (const [key, count] of Object.entries(debt)) {
    const [file, , , kind] = /** @type {[string, string[], string, "color" | "important"]} */ (JSON.parse(key));
    const bucket = counts[file];
    if (bucket) bucket[kind] += count;
  }
  return { checked: Object.keys(files).length, failures, legacyDebt: counts };
}

export function auditInterfaceStyles() {
  const { references, required } = trustedQualityReferences("interface");
  const baseline = JSON.parse(readFileSync(styleBaselineFile, "utf8"));
  const result = inspectInterfaceStyles(
    Object.fromEntries(interfaceStyleFiles.map((file) => [file, readFileSync(file, "utf8")])),
    baseline,
  );
  for (const trusted of references) {
    const previous = previousInterfaceStyles(trusted, required);
    if (previous) result.failures.push(...reviewInterfaceStyleDebt(baseline, previous, false));
  }
  return result;
}

if (import.meta.main) {
  const report = auditInterfaceStyles();
  console.log(JSON.stringify(report));
  if (report.failures.length) process.exitCode = 1;
}
